/**
 * Salida estructurada con reintentos: pide al proveedor el JSON del esquema, lo valida con zod y, si no
 * pasa, le devuelve su respuesta y los errores para que la corrija (lo que hace Instructor con max_retries).
 * El formato nativo del proveedor garantiza la forma; los refine (sumas, "Out of scope:") solo los ve zod.
 */

// Exportado por el SDK de OpenAI (está en su package.json), aunque bajo _vendor: lo usa su propio streaming.
import { partialParse } from "openai/_vendor/partial-json-parser/parser.mjs";
import type { z } from "zod";

import type { ChatPrompt, Completion, Provider } from "./providers.ts";

export type StructuredEvent<T> =
  | { readonly kind: "partial"; readonly value: unknown } // el objeto a medias del intento en curso, sin validar
  | { readonly kind: "retry"; readonly attempt: number; readonly maxAttempts: number; readonly errors: string[]; readonly completion: Completion }
  | { readonly kind: "result"; readonly value: T; readonly attempts: number; readonly completion: Completion };

/** Ningún intento validó: la respuesta del LLM es inservible (502). Lleva el último intento, que también se pagó. */
export class StructuredOutputError extends Error {
  readonly completion: Completion;
  constructor(attempts: number, errors: string[], completion: Completion) {
    super(`La respuesta no cumplió el esquema tras ${attempts} intentos: ${errors.join("; ")}`);
    this.name = "StructuredOutputError";
    this.completion = completion;
  }
}

function validate<T>(schema: z.ZodType<T>, text: string): { ok: true; value: T } | { ok: false; errors: string[] } {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (error) {
    return { ok: false, errors: [`La respuesta no es JSON válido: ${(error as Error).message}`] };
  }
  const parsed = schema.safeParse(json);
  if (parsed.success) return { ok: true, value: parsed.data };
  return { ok: false, errors: parsed.error.issues.map(({ path, message }) => (path.length ? `${path.join(".")}: ${message}` : message)) };
}

/** Un intento: emite un partial cada vez que el texto acumulado da un objeto nuevo, y devuelve el Completion. */
async function* attemptOnce(provider: Provider, prompt: ChatPrompt, schema: z.ZodType): AsyncGenerator<{ kind: "partial"; value: unknown }, Completion> {
  let text = "";
  let last = "";
  for await (const item of provider.stream(prompt, schema)) {
    if (item.kind === "done") return item.completion;
    text += item.text;
    let value: unknown;
    try {
      value = partialParse(text);
    } catch {
      continue; // aún no parece JSON (o no lo es: lo dirá la validación del intento)
    }
    const serialized = JSON.stringify(value);
    if (serialized === last) continue;
    last = serialized;
    yield { kind: "partial", value };
  }
  throw new Error("El proveedor cerró el streaming sin el Completion final");
}

export async function* streamStructured<T>(
  provider: Provider,
  prompt: ChatPrompt,
  schema: z.ZodType<T>,
  maxAttempts: number,
): AsyncGenerator<StructuredEvent<T>> {
  let messages = prompt.messages;
  for (let attempt = 1; ; attempt++) {
    const completion = yield* attemptOnce(provider, { system: prompt.system, messages }, schema);
    const validation: ReturnType<typeof validate<T>> = completion.refusal
      ? { ok: false, errors: [`El modelo se negó a responder: ${completion.refusal}`] }
      : validate(schema, completion.text);
    if (validation.ok) {
      yield { kind: "result", value: validation.value, attempts: attempt, completion };
      return;
    }
    const { errors } = validation;
    if (attempt >= maxAttempts) throw new StructuredOutputError(attempt, errors, completion);
    yield { kind: "retry", attempt, maxAttempts, errors, completion };
    messages = [
      ...messages,
      { role: "assistant", content: completion.text || "(sin respuesta)" }, // Anthropic rechaza un assistant vacío
      {
        role: "user",
        content: `Tu respuesta no cumple el esquema:\n${errors.map((error) => `- ${error}`).join("\n")}\nDevuelve el objeto JSON completo, corregido.`,
      },
    ];
  }
}
