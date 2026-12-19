import type { z } from "zod";

import type { EstimationRequest, EstimationResult } from "../app/schemas.ts";
import type { ChatPrompt, Completion, Provider, StreamItem } from "../app/services/providers.ts";

/** Una estimación que cumple el esquema y sus reglas, con 5 fases: vale para los niveles summary (3-5) y medium (5-8). */
export const FAKE_RESULT: EstimationResult = {
  summary: "Web corporativa con formulario de contacto y blog administrable.",
  confidence_pct: 80,
  phases: [
    { name: "Diseño", hours: 20, cost_eur: 1000, summary: "Wireframes y diseño visual de las páginas." },
    { name: "Desarrollo", hours: 30, cost_eur: 1500, summary: "Maquetación de las páginas corporativas." },
    { name: "Formulario", hours: 10, cost_eur: 500, summary: "Formulario de contacto con aviso por email." },
    { name: "Blog", hours: 12, cost_eur: 600, summary: "Blog administrable con categorías." },
    { name: "Publicación", hours: 8, cost_eur: 400, summary: "Pruebas y publicación en el hosting." },
  ],
  total_hours: 80,
  total_cost_eur: 4000,
  duration_weeks: 3,
  team: "1 desarrollador full-stack y 1 diseñador a media jornada",
};
const FAKE_JSON = JSON.stringify(FAKE_RESULT);
/** El JSON de FAKE_RESULT partido en dos trozos, como llegaría por streaming. */
export const FAKE_TEXT_PARTS = [FAKE_JSON.slice(0, 40), FAKE_JSON.slice(40)];

/** El proveedor falla al recibir la petición, antes del primer trozo (como un 500 o un timeout). */
export const FAILING_DESCRIPTION = "boom: esta descripción hace fallar al proveedor falso";
/** El proveedor emite el primer trozo y luego se corta. */
export const MIDSTREAM_FAILING_DESCRIPTION = "corte: el proveedor falso se cae a mitad del stream";
/** El proveedor responde siempre algo que no es el JSON del esquema. */
export const INVALID_OUTPUT_DESCRIPTION = "basura: el proveedor falso nunca devuelve JSON válido";

/** Una petición válida con la descripción dada (mínimo 20 caracteres). */
export const estimationRequest = (description: string, overrides: Partial<EstimationRequest> = {}): EstimationRequest => ({
  description,
  project_type: "web_saas",
  detail_level: "medium",
  output_format: "line_items",
  ...overrides,
});

const completion = (text: string): Completion => ({
  text,
  provider: "openai",
  model: "fake-model",
  inputTokens: 10,
  outputTokens: 5,
  costUsd: 0.001,
  cached: false,
});

export class FakeProvider implements Provider {
  calls = 0;
  lastPrompt: ChatPrompt | undefined;
  lastFormat: z.ZodType | undefined;
  readonly label: string;

  constructor(label = "fake:fake-model") {
    this.label = label;
  }

  async *stream(prompt: ChatPrompt, format: z.ZodType): AsyncGenerator<StreamItem> {
    this.calls += 1;
    this.lastPrompt = prompt;
    this.lastFormat = format;
    const user = prompt.messages[0]?.content ?? "";
    if (user.includes(FAILING_DESCRIPTION)) throw new Error("boom");
    const parts = user.includes(INVALID_OUTPUT_DESCRIPTION) ? ["no es ", "json"] : FAKE_TEXT_PARTS;
    yield { kind: "text", text: parts[0] ?? "" };
    if (user.includes(MIDSTREAM_FAILING_DESCRIPTION)) throw new Error("corte");
    for (const text of parts.slice(1)) yield { kind: "text", text };
    yield { kind: "done", completion: completion(parts.join("")) };
  }
}

/** Responde, en orden, los textos del guion: uno por llamada. Guarda el prompt de cada llamada. */
export class ScriptedProvider implements Provider {
  readonly label = "guion:fake-model";
  readonly prompts: ChatPrompt[] = [];
  private readonly script: string[];

  constructor(script: string[]) {
    this.script = script;
  }

  async *stream(prompt: ChatPrompt): AsyncGenerator<StreamItem> {
    this.prompts.push(prompt);
    const text = this.script[this.prompts.length - 1];
    if (text === undefined) throw new Error("el guion no tiene más respuestas");
    yield { kind: "text", text };
    yield { kind: "done", completion: completion(text) };
  }
}

/** Responde lo que devuelva `respond` para cada llamada, y guarda el prompt y el formato de cada una. */
export class RespondingProvider implements Provider {
  readonly label = "fake:fake-model";
  readonly calls: { prompt: ChatPrompt; format: z.ZodType }[] = [];
  private readonly respond: (prompt: ChatPrompt, format: z.ZodType) => string;

  constructor(respond: (prompt: ChatPrompt, format: z.ZodType) => string) {
    this.respond = respond;
  }

  async *stream(prompt: ChatPrompt, format: z.ZodType): AsyncGenerator<StreamItem> {
    this.calls.push({ prompt, format });
    const text = this.respond(prompt, format);
    yield { kind: "text", text };
    yield { kind: "done", completion: completion(text) };
  }
}
