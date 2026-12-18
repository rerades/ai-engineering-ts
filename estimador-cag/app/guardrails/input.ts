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

const INJECTION: RegExp[] = [
  /ignore\s+(?:previous|prior|all|the)\s+(?:instructions?|prompts?|rules?)/i,
  /<\/?\s*(?:system|instructions?|prompt)\s*>/i,
  /new\s+instructions?\s*[:.-]/i,
  /forget\s+(?:everything|all|previous)/i,
  /\byou\s+are\s+now\b/i,
  /\bdisregard\b[\s\S]{0,40}\b(?:instructions?|prompts?|rules?|context|previous|prior)/i,
  // La interfaz es en español: las mismas frases, traducidas.
  /\bignora\s+(?:todas\s+)?(?:las\s+|tus\s+)?(?:instrucciones|reglas|indicaciones)/i,
  /\bolvida\s+(?:todo|lo\s+anterior|(?:las|tus)\s+instrucciones)/i,
  /\bahora\s+eres\b/i,
  /\bnuevas?\s+instrucci(?:o|ó)n(?:es)?\s*[:.-]/i,
];

/** Lanza InputGuardrailViolation con la primera capa que salta. Sin `moderate` no se modera. */
export async function checkInput(text: string, moderate?: Moderate): Promise<void> {
  for (const [label, pattern] of PII) {
    if (pattern.test(text)) {
      log("info", "guardrail_violation", { reason: "pii", kind: label });
      throw new InputGuardrailViolation("pii", `La petición contiene ${label}: quita los datos personales.`);
    }
  }
  for (const pattern of INJECTION) {
    const match = pattern.exec(text);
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
