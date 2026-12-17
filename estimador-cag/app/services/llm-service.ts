import type { Settings } from "../config.ts";
import { errorMessage, log } from "../log.ts";
import { PROMPT_VERSIONS, type RenderedPrompt, renderEstimationPrompt } from "../prompts/loader.ts";
import type { EstimationRequest } from "../schemas.ts";
import type { Completion, Provider } from "./providers.ts";

/** Un Completion más la versión del prompt que lo generó. */
export type Estimation = Completion & { readonly promptVersion: string };

export type EstimationStreamItem = { readonly kind: "text"; readonly text: string } | { readonly kind: "done"; readonly estimation: Estimation };

/** `version` elige la carpeta de app/prompts/estimation/; sin ella se usa PROMPT_VERSION. */
export type Estimator = {
  /** El prompt que recibiría el modelo para esta petición. */
  renderPrompt(request: EstimationRequest, version?: string): RenderedPrompt;
  /** Lo mismo que streamEstimation, pero solo el resultado final. */
  generateEstimation(request: EstimationRequest, version?: string): Promise<Estimation>;
  /**
   * Emite el texto a trozos y, como último elemento, la Estimation con modelo y uso.
   * En un hit de caché el texto llega de una vez y no se llama al LLM.
   */
  streamEstimation(request: EstimationRequest, version?: string): AsyncGenerator<EstimationStreamItem>;
};

export function createEstimator({ settings, provider }: { settings: Settings; provider: Provider }): Estimator {
  if (!PROMPT_VERSIONS.includes(settings.promptVersion)) {
    throw new Error(`PROMPT_VERSION=${settings.promptVersion} no existe; versiones: ${PROMPT_VERSIONS.join(", ")}`);
  }
  const renderPrompt = (request: EstimationRequest, version = settings.promptVersion) => renderEstimationPrompt(request, version);

  // Caché exact-match: [proveedor, modelo, system, user] del principal serializado -> Estimation. El prompt
  // renderizado ya contiene la versión y los cuatro campos del formulario. Una respuesta del respaldo se
  // guarda con la misma clave: es la respuesta a esta petición, la sirva quien la sirva.
  // ponytail: en memoria y sin límite, una por proceso; pasar a LRU con tamaño o a Redis si crece o hay que compartirla.
  const cache = new Map<string, Estimation>();

  const cacheKey = ({ system, user }: RenderedPrompt) => JSON.stringify([settings.primary.provider, settings.primary.model, system, user]);

  // Los tokens describen la respuesta guardada; el coste es el de esta llamada, que no hizo ninguna.
  const cacheHit = (key: string): Estimation | undefined => {
    const estimation = cache.get(key);
    return estimation && { ...estimation, cached: true, costUsd: 0 };
  };

  const elapsedMs = (started: number) => Math.round(performance.now() - started);

  async function* streamEstimation(request: EstimationRequest, version?: string): AsyncGenerator<EstimationStreamItem> {
    const started = performance.now();
    const prompt = renderPrompt(request, version);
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
        log("error", "llm_call_failed", {
          prompt_version: prompt.version,
          prompt_hash: prompt.hash,
          provider: provider.label,
          latency_ms: elapsedMs(started),
          error: errorMessage(error),
        });
        throw error;
      }
      cache.set(key, estimation);
    }
    log("info", "llm_call", {
      prompt_version: prompt.version,
      prompt_hash: prompt.hash,
      provider: estimation.provider,
      model: estimation.model,
      input_tokens: estimation.inputTokens,
      output_tokens: estimation.outputTokens,
      cost_usd: estimation.costUsd,
      latency_ms: elapsedMs(started),
      cache_hit: estimation.cached,
    });
    yield { kind: "done", estimation };
  }

  return {
    renderPrompt,
    streamEstimation,

    async generateEstimation(request, version) {
      for await (const item of streamEstimation(request, version)) if (item.kind === "done") return item.estimation;
      throw new Error("El stream de la estimación terminó sin resultado");
    },
  };
}
