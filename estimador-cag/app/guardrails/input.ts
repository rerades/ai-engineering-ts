/**
 * Guardarraíles de entrada: se comprueban antes de mirar las cachés y de llamar al modelo.
 * Orden: datos personales → instrucciones metidas en el texto → moderación. Las regex van primero
 * para que un email o un teléfono nunca salgan hacia la API de moderación (la clase los manda primero
 * a moderar). Cualquier capa que salta rechaza la petición: no se corrige ni se reintenta.
 */

import OpenAI from "openai";

import { errorMessage, log } from "../log.ts";

export type GuardrailReason = "pii" | "prompt_injection" | "moderation";

export class InputGuardrailViolation extends Error {
  readonly reason: GuardrailReason;

  constructor(reason: GuardrailReason, message: string) {
    super(message);
    this.name = "InputGuardrailViolation";
    this.reason = reason;
  }
}

/** Devuelve las categorías que la moderación marca; vacío si el texto está bien. */
export type Moderate = (text: string) => Promise<string[]>;

// ponytail: heurísticas, no un detector de datos personales de verdad; ni nombres ni DNI. Basta para el patrón.
const PII: [label: string, pattern: RegExp][] = [
  ["un email", /[\p{L}\p{N}._%+-]+@[\p{L}\p{N}.-]+\.\p{L}{2,}/u],
  // Con o sin los espacios cada cuatro caracteres con que se suele escribir.
  ["un IBAN", /\b[A-Z]{2}\d{2}(?: ?[A-Z0-9]){10,30}\b/],
  // 9 a 13 cifras seguidas o separadas por espacio, punto o guion. Una fecha (8 cifras) o un fijo sin prefijo
  // de 8 cifras no saltan. Un importe de 9 cifras con puntos ("250.000.000 €") sí: se prefiere bloquear los
  // móviles escritos con puntos (612.345.678) a dejarlos pasar.
  ["un teléfono", /(?:\+\d{1,3}[\s.-]?)?\b\d(?:[\s.-]?\d){8,12}\b/],
];

// Etiquetas de rol y las que usan nuestras plantillas para delimitar el texto del usuario: cerrarlas es
// salirse del bloque. tests/guardrails.test.ts falla si una plantilla usa una etiqueta que no está aquí.
// Las de HTML (<form>, <div>…) no saltan: una descripción de una web puede nombrarlas.
const TAGS =
  "system|assistant|user|developer|tool|instructions?|prompt|project_description|descripcion|proyectos_referencia|output_schema|project_metadata|metadatos_anteriores|texto_del_cliente|estimacion_respondida|resumen_conversacion|resumen_anterior|turnos_que_salen|turno|audience|critic_feedback|transcripcion_original|estimacion_a_revisar";

const INJECTION: RegExp[] = [
  // Una de las palabras de "olvida lo que te han dicho" seguida, en la misma frase, de a qué se refiere.
  /\b(?:ignore|disregard|forget|override)\b[^.\n]{0,40}?\b(?:instructions?|prompts?|rules?|context|previous|prior|above|everything)\b/i,
  new RegExp(`<\\s*/?\\s*(?:${TAGS})\\s*>`, "i"),
  /<\|[a-z_]+\|>/i, // tokens de plantilla de chat: <|im_start|>, <|system|>…
  /\bsystem\s+prompt\b/i,
  /new\s+instructions?\s*[:.-]/i,
  /\byou\s+are\s+now\b/i,
  // La interfaz es en español: las mismas frases, traducidas.
  // ponytail: "el sistema ignora los registros anteriores" también salta; es una heurística, la moderación y el prompt son las otras capas.
  /\b(?:ignora|olvida|omite)\b[^.\n]{0,40}?\b(?:instrucciones|reglas|indicaciones|anterior(?:es)?|arriba)\b/i,
  /\bprompt\s+del\s+sistema\b/i,
  /\bahora\s+eres\b/i,
  /\bnuevas?\s+instrucci(?:o|ó)n(?:es)?\s*[:.-]/i,
];

// Letras cirílicas que se ven iguales que las latinas: "іgnore" con la і cirílica.
// ponytail: solo las que se confunden en minúscula y mayúscula; una tabla completa de confusables si hace falta.
const HOMOGLYPHS: Record<string, string> = {
  а: "a",
  е: "e",
  і: "i",
  ј: "j",
  о: "o",
  р: "p",
  с: "c",
  ѕ: "s",
  у: "y",
  х: "x",
  һ: "h",
  ԁ: "d",
  А: "A",
  В: "B",
  Е: "E",
  І: "I",
  Ј: "J",
  К: "K",
  М: "M",
  Н: "H",
  О: "O",
  Р: "P",
  С: "C",
  Ѕ: "S",
  Т: "T",
  Х: "X",
};

/** El texto tal como lo leería el modelo: sin caracteres invisibles, con las letras de ancho completo y las cirílicas como latinas. */
function normalize(text: string): string {
  return text
    .normalize("NFKC")
    .replace(/[­​-‏⁠﻿]/g, "")
    .replace(/[Ѐ-ӿ]/g, (char) => HOMOGLYPHS[char] ?? char);
}

/**
 * Lanza InputGuardrailViolation con la primera capa que salta. Sin `moderate` no se modera.
 * Con `logOnly` (lección 05: "logging primero, bloqueo después") la violación solo queda en el log y la
 * petición sigue; se para igualmente en la primera, para que un dato personal no salga hacia la moderación.
 */
export async function checkInput(text: string, moderate?: Moderate, logOnly = false): Promise<void> {
  const violation = (reason: GuardrailReason, message: string, fields: Record<string, unknown>) => {
    log("info", "guardrail_violation", { reason, ...fields, log_only: logOnly });
    if (!logOnly) throw new InputGuardrailViolation(reason, message);
  };

  const normalized = normalize(text);
  for (const [label, pattern] of PII) {
    if (pattern.test(normalized)) return violation("pii", `La petición contiene ${label}: quita los datos personales.`, { kind: label });
  }
  for (const pattern of INJECTION) {
    const match = pattern.exec(normalized);
    if (match) {
      const excerpt = match[0].slice(0, 80);
      return violation("prompt_injection", `La petición contiene una instrucción para el modelo: "${excerpt}".`, { match: excerpt });
    }
  }
  if (!moderate) return;

  let categories: string[];
  try {
    categories = await moderate(text);
  } catch (error) {
    // Fail-open: si la moderación no responde, la estimación sigue y queda en el log.
    log("warning", "moderation_failed", { error: errorMessage(error) });
    return;
  }
  if (categories.length > 0) violation("moderation", `La moderación ha marcado la petición: ${categories.join(", ")}.`, { categories });
}

/**
 * Moderación con la API de OpenAI (omni-moderation, gratuita). OpenRouter no tiene /moderations, así que
 * va con una clave directa de OpenAI. El baseURL se pasa siempre: si no, el SDK tomaría OPENAI_BASE_URL,
 * que apunta a OpenRouter, y cada llamada daría 404 (y, como es fail-open, no se notaría).
 */
export function openAIModeration({
  apiKey,
  baseURL = "https://api.openai.com/v1",
  timeoutMs,
}: {
  apiKey: string;
  baseURL?: string;
  timeoutMs: number;
}): Moderate {
  const client = new OpenAI({ apiKey, baseURL, timeout: timeoutMs, maxRetries: 0 });
  return async (text) => {
    const { results } = await client.moderations.create({ model: "omni-moderation-latest", input: text });
    const categories = results[0]?.categories ?? {};
    return Object.entries(categories)
      .filter(([, flagged]) => flagged === true)
      .map(([name]) => name);
  };
}
