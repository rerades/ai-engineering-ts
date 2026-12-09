import type { EstimationRequest } from "../app/schemas.ts";
import type { Completion, Prompt, Provider, StreamItem } from "../app/services/providers.ts";

export const FAKE_TEXT_PARTS = ["## Estimación", " de prueba"];
export const FAILING_DESCRIPTION = "boom: esta descripción hace fallar al proveedor falso";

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

  private completion(prompt: Prompt): Completion {
    this.calls += 1;
    this.lastPrompt = prompt;
    if (prompt.userPrompt.includes(FAILING_DESCRIPTION)) throw new Error("boom");
    return { text: FAKE_TEXT_PARTS.join(""), model: "fake-model", inputTokens: 10, outputTokens: 5, costUsd: 0.001, cached: false };
  }

  async complete(prompt: Prompt): Promise<Completion> {
    return this.completion(prompt);
  }

  async *stream(prompt: Prompt): AsyncGenerator<StreamItem> {
    const completion = this.completion(prompt);
    for (const text of FAKE_TEXT_PARTS) yield { kind: "text", text };
    yield { kind: "done", completion };
  }
}
