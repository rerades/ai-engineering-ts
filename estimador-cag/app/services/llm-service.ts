import type { Settings } from "../config.ts";
import { type RenderedPrompt, renderEstimationPrompt } from "../prompts/loader.ts";
import type { EstimationRequest } from "../schemas.ts";
import type { Completion, Provider } from "./providers.ts";

/** Un Completion más la versión del prompt que lo generó. */
export type Estimation = Completion & { readonly promptVersion: string };

export type EstimationStreamItem = { readonly kind: "text"; readonly text: string } | { readonly kind: "done"; readonly estimation: Estimation };

type Mode = "complete" | "stream";

export type Estimator = {
  /** El prompt que recibiría el modelo para esta petición, con la versión configurada. */
  renderPrompt(request: EstimationRequest): RenderedPrompt;
  generateEstimation(request: EstimationRequest): Promise<Estimation>;
  /**
   * Emite el texto a trozos y, como último elemento, la Estimation con modelo y uso.
   * En un hit de caché el texto llega de una vez y no se llama al LLM.
   */
  streamEstimation(request: EstimationRequest): AsyncGenerator<EstimationStreamItem>;
};

function log(level: "info" | "error", event: string, fields: Record<string, unknown>): void {
  process.stdout.write(`${JSON.stringify({ timestamp: new Date().toISOString(), level, event, ...fields })}\n`);
}

export function createEstimator({ settings, provider }: { settings: Settings; provider: Provider }): Estimator {
  const renderPrompt = (request: EstimationRequest) => renderEstimationPrompt(request, settings.promptVersion);

  // Caché exact-match: [proveedor, modelo, system, user] serializado -> Estimation. El prompt renderizado
  // ya contiene la versión y los cuatro campos del formulario.
  // ponytail: en memoria y sin límite, una por proceso; pasar a LRU con tamaño o a Redis si crece o hay que compartirla.
  const cache = new Map<string, Estimation>();

  const cacheKey = ({ system, user }: RenderedPrompt) => JSON.stringify([settings.llmProvider, settings.llmModel, system, user]);

  // Los tokens describen la respuesta guardada; el coste es el de esta llamada, que no hizo ninguna.
  const cacheHit = (key: string): Estimation | undefined => {
    const estimation = cache.get(key);
    return estimation && { ...estimation, cached: true, costUsd: 0 };
  };

  const elapsedMs = (started: number) => Math.round(performance.now() - started);

  const logCall = (estimation: Estimation, started: number, mode: Mode) =>
    log("info", "llm_call", {
      mode,
      prompt_version: estimation.promptVersion,
      provider: settings.llmProvider,
      model: estimation.model,
      input_tokens: estimation.inputTokens,
      output_tokens: estimation.outputTokens,
      cost_usd: estimation.costUsd,
      latency_ms: elapsedMs(started),
      cache_hit: estimation.cached,
    });

  const logFailure = (error: unknown, started: number, mode: Mode) =>
    log("error", "llm_call_failed", {
      mode,
      prompt_version: settings.promptVersion,
      provider: settings.llmProvider,
      model: settings.llmModel,
      latency_ms: elapsedMs(started),
      error: errorMessage(error),
    });

  return {
    renderPrompt,

    async generateEstimation(request) {
      const started = performance.now();
      const prompt = renderPrompt(request);
      const key = cacheKey(prompt);
      let estimation = cacheHit(key);
      if (!estimation) {
        try {
          const completion = await provider.complete({ systemPrompt: prompt.system, userPrompt: prompt.user });
          estimation = { ...completion, promptVersion: prompt.version };
        } catch (error) {
          logFailure(error, started, "complete");
          throw error;
        }
        cache.set(key, estimation);
      }
      logCall(estimation, started, "complete");
      return estimation;
    },

    async *streamEstimation(request) {
      const started = performance.now();
      const prompt = renderPrompt(request);
      const key = cacheKey(prompt);
      let estimation = cacheHit(key);
      if (estimation) {
        yield { kind: "text", text: estimation.text };
      } else {
        try {
          for await (const item of provider.stream({ systemPrompt: prompt.system, userPrompt: prompt.user })) {
            if (item.kind === "done") estimation = { ...item.completion, promptVersion: prompt.version };
            else yield item;
          }
          if (!estimation) throw new Error("El proveedor cerró el streaming sin el Completion final");
        } catch (error) {
          logFailure(error, started, "stream");
          throw error;
        }
        cache.set(key, estimation);
      }
      logCall(estimation, started, "stream");
      yield { kind: "done", estimation };
    },
  };
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
