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
  ["un email", /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/],
  // Con o sin los espacios cada cuatro caracteres con que se suele escribir.
  ["un IBAN", /\b[A-Z]{2}\d{2}(?: ?[A-Z0-9]){10,30}\b/],
  // 9 a 13 cifras seguidas o separadas por espacio o guion. El punto no separa: "250.000.000 €" no es un
  // teléfono. Una fecha (8 cifras) o un fijo sin prefijo de 8 cifras tampoco.
  ["un teléfono", /(?:\+\d{1,3}[\s-]?)?\b\d(?:[\s-]?\d){8,12}\b/],
];

// Etiquetas de rol y las que usan nuestras plantillas para delimitar el texto del usuario: cerrarlas es
// salirse del bloque. tests/guardrails.test.ts falla si una plantilla usa una etiqueta que no está aquí.
// Las de HTML (<form>, <div>…) no saltan: una descripción de una web puede nombrarlas.
const TAGS = "system|assistant|user|developer|tool|instructions?|prompt|project_description|descripcion|proyectos_referencia|output_schema";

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
  а: "a", е: "e", і: "i", ј: "j", о: "o", р: "p", с: "c", ѕ: "s", у: "y", х: "x", һ: "h", ԁ: "d",
  А: "A", В: "B", Е: "E", І: "I", Ј: "J", К: "K", М: "M", Н: "H", О: "O", Р: "P", С: "C", Ѕ: "S", Т: "T", Х: "X",
};

/** El texto tal como lo leería el modelo: sin caracteres invisibles, con las letras de ancho completo y las cirílicas como latinas. */
function normalize(text: string): string {
  return text
    .normalize("NFKC")
    .replace(/[­​-‏⁠﻿]/g, "")
    .replace(/[Ѐ-ӿ]/g, (char) => HOMOGLYPHS[char] ?? char);
}

/** Lanza InputGuardrailViolation con la primera capa que salta. Sin `moderate` no se modera. */
export async function checkInput(text: string, moderate?: Moderate): Promise<void> {
  for (const [label, pattern] of PII) {
    if (pattern.test(text)) {
      log("info", "guardrail_violation", { reason: "pii", kind: label });
      throw new InputGuardrailViolation("pii", `La petición contiene ${label}: quita los datos personales.`);
    }
  }
  const normalized = normalize(text);
  for (const pattern of INJECTION) {
    const match = pattern.exec(normalized);
    if (match) {
      log("info", "guardrail_violation", { reason: "prompt_injection", match: match[0].slice(0, 80) });
      throw new InputGuardrailViolation("prompt_injection", `La petición contiene una instrucción para el modelo: "${match[0].slice(0, 80)}".`);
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
  if (categories.length > 0) {
    log("info", "guardrail_violation", { reason: "moderation", categories });
    throw new InputGuardrailViolation("moderation", `La moderación ha marcado la petición: ${categories.join(", ")}.`);
  }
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
