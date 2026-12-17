import type { EstimationRequest } from "../app/schemas.ts";
import type { Completion, Prompt, Provider, StreamItem } from "../app/services/providers.ts";

export const FAKE_TEXT_PARTS = ["## Estimación", " de prueba"];
/** El proveedor falla al recibir la petición, antes del primer trozo (como un 500 o un timeout). */
export const FAILING_DESCRIPTION = "boom: esta descripción hace fallar al proveedor falso";
/** El proveedor emite el primer trozo y luego se corta. */
export const MIDSTREAM_FAILING_DESCRIPTION = "corte: el proveedor falso se cae a mitad del stream";

/** Una petición válida con la descripción dada (mínimo 20 caracteres). */
export const estimationRequest = (description: string, overrides: Partial<EstimationRequest> = {}): EstimationRequest => ({
  description,
  project_type: "web_saas",
  detail_level: "medium",
  output_format: "line_items",
  ...overrides,
});

export class FakeProvider implements Provider {
  calls = 0;
  lastPrompt: Prompt | undefined;
  readonly label: string;

  constructor(label = "fake:fake-model") {
    this.label = label;
  }

  async *stream(prompt: Prompt): AsyncGenerator<StreamItem> {
    this.calls += 1;
    this.lastPrompt = prompt;
    if (prompt.userPrompt.includes(FAILING_DESCRIPTION)) throw new Error("boom");
    const [first = "", ...rest] = FAKE_TEXT_PARTS;
    yield { kind: "text", text: first };
    if (prompt.userPrompt.includes(MIDSTREAM_FAILING_DESCRIPTION)) throw new Error("corte");
    for (const text of rest) yield { kind: "text", text };
    const completion: Completion = {
      text: FAKE_TEXT_PARTS.join(""),
      provider: "openai",
      model: "fake-model",
      inputTokens: 10,
      outputTokens: 5,
      costUsd: 0.001,
      cached: false,
    };
    yield { kind: "done", completion };
  }
}
