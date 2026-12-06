import type { Completion, Provider, StreamItem } from "../app/services/providers.ts";

export const FAKE_TEXT_PARTS = ["## Estimación", " de prueba"];
export const FAILING_TRANSCRIPT = "boom";

/** Proveedor sin red: cuenta las llamadas y falla con la transcripción "boom". */
export class FakeProvider implements Provider {
  calls = 0;

  private completion(transcript: string): Completion {
    this.calls += 1;
    if (transcript === FAILING_TRANSCRIPT) throw new Error("boom");
    return { text: FAKE_TEXT_PARTS.join(""), model: "fake-model", inputTokens: 10, outputTokens: 5, costUsd: 0.001, cached: false };
  }

  async complete({ transcript }: { transcript: string }): Promise<Completion> {
    return this.completion(transcript);
  }

  async *stream({ transcript }: { transcript: string }): AsyncGenerator<StreamItem> {
    const completion = this.completion(transcript);
    for (const text of FAKE_TEXT_PARTS) yield { kind: "text", text };
    yield { kind: "done", completion };
  }
}
