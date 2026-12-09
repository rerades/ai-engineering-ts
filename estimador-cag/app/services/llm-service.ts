import type { Settings } from "../config.ts";
import { ESTIMATION_EXAMPLES } from "../context/examples.ts";
import type { DetailLevel, EstimationRequest, OutputFormat, ProjectType } from "../schemas.ts";
import type { Completion, Provider, StreamItem } from "./providers.ts";

export const SYSTEM_INSTRUCTIONS = `Eres un estimador de proyectos de software con más de 15 años de experiencia.
Recibes la transcripción de una reunión con un cliente y generas una estimación de esfuerzo.

Reglas:
- Básate en las estimaciones previas de referencia: imita su formato y mantén horas coherentes con ellas.
- Desglosa en tareas con horas y coste (tarifa 50 €/h). El total debe ser la suma exacta de las tareas.
- Indica equipo recomendado y duración estimada.
- Si la transcripción no da información suficiente, indica qué supuestos has hecho.
- Responde solo con la estimación, en Markdown y en español.`;

export function buildSystemPrompt(): string {
  const examples = ESTIMATION_EXAMPLES.map(
    (example, index) => `### Ejemplo ${index + 1}\n**Reunión:** ${example.meetingSummary}\n\n${example.estimation}`,
  ).join("\n\n");
  return `${SYSTEM_INSTRUCTIONS}\n\n## Estimaciones previas de referencia\n\n${examples}`;
}

// ponytail: el prompt de usuario sigue en el código; la parte 2 lo saca a templates versionadas.
export const PROMPT_VERSION = "v1";

const PROJECT_TYPES: Record<ProjectType, string> = {
  mobile_app: "App móvil",
  web_saas: "Aplicación web SaaS",
  internal_tool: "Herramienta interna",
  data_pipeline: "Pipeline de datos",
};

const DETAIL_LEVELS: Record<DetailLevel, string> = {
  summary: "resumen, solo los bloques principales",
  medium: "medio, las tareas principales con horas y coste",
  detailed: "detallado, desglose fino de tareas con horas, coste y supuestos",
};

const OUTPUT_FORMATS: Record<OutputFormat, string> = {
  phases_table: "una tabla Markdown por fases (fase, horas, coste)",
  line_items: "una lista numerada de partidas con horas y coste, como en los ejemplos",
  narrative: "texto narrativo en párrafos, con las cifras dentro del texto",
};

export function buildUserPrompt(request: EstimationRequest): string {
  return `Tipo de proyecto: ${PROJECT_TYPES[request.project_type]}
Nivel de detalle: ${DETAIL_LEVELS[request.detail_level]}
Formato de salida: ${OUTPUT_FORMATS[request.output_format]}. Este formato manda sobre el de los ejemplos.

Descripción del proyecto:
${request.description}`;
}

type Mode = "complete" | "stream";

export type Estimator = {
  generateEstimation(request: EstimationRequest): Promise<Completion>;
  /**
   * Emite el texto a trozos y, como último elemento, el Completion con modelo y uso.
   * En un hit de caché el texto llega de una vez y no se llama al LLM.
   */
  streamEstimation(request: EstimationRequest): AsyncGenerator<StreamItem>;
};

function log(level: "info" | "error", event: string, fields: Record<string, unknown>): void {
  process.stdout.write(`${JSON.stringify({ timestamp: new Date().toISOString(), level, event, ...fields })}\n`);
}

export function createEstimator({ settings, provider }: { settings: Settings; provider: Provider }): Estimator {
  // Caché exact-match: [proveedor, modelo, prompt de usuario] serializado -> Completion.
  // ponytail: en memoria y sin límite, una por proceso; pasar a LRU con tamaño o a Redis si crece o hay que compartirla.
  const cache = new Map<string, Completion>();

  const cacheKey = (userPrompt: string) => JSON.stringify([settings.llmProvider, settings.llmModel, userPrompt]);

  // Los tokens describen la respuesta guardada; el coste es el de esta llamada, que no hizo ninguna.
  const cacheHit = (key: string): Completion | undefined => {
    const completion = cache.get(key);
    return completion && { ...completion, cached: true, costUsd: 0 };
  };

  const elapsedMs = (started: number) => Math.round(performance.now() - started);

  const logCall = (completion: Completion, started: number, mode: Mode) =>
    log("info", "llm_call", {
      mode,
      prompt_version: PROMPT_VERSION,
      provider: settings.llmProvider,
      model: completion.model,
      input_tokens: completion.inputTokens,
      output_tokens: completion.outputTokens,
      cost_usd: completion.costUsd,
      latency_ms: elapsedMs(started),
      cache_hit: completion.cached,
    });

  const logFailure = (error: unknown, started: number, mode: Mode) =>
    log("error", "llm_call_failed", {
      mode,
      prompt_version: PROMPT_VERSION,
      provider: settings.llmProvider,
      model: settings.llmModel,
      latency_ms: elapsedMs(started),
      error: errorMessage(error),
    });

  return {
    async generateEstimation(request) {
      const started = performance.now();
      const userPrompt = buildUserPrompt(request);
      const key = cacheKey(userPrompt);
      let completion = cacheHit(key);
      if (!completion) {
        try {
          completion = await provider.complete({ systemPrompt: buildSystemPrompt(), userPrompt });
        } catch (error) {
          logFailure(error, started, "complete");
          throw error;
        }
        cache.set(key, completion);
      }
      logCall(completion, started, "complete");
      return completion;
    },

    async *streamEstimation(request) {
      const started = performance.now();
      const userPrompt = buildUserPrompt(request);
      const key = cacheKey(userPrompt);
      let completion = cacheHit(key);
      if (completion) {
        yield { kind: "text", text: completion.text };
      } else {
        try {
          for await (const item of provider.stream({ systemPrompt: buildSystemPrompt(), userPrompt })) {
            if (item.kind === "done") completion = item.completion;
            else yield item;
          }
          if (!completion) throw new Error("El proveedor cerró el streaming sin el Completion final");
        } catch (error) {
          logFailure(error, started, "stream");
          throw error;
        }
        cache.set(key, completion);
      }
      logCall(completion, started, "stream");
      yield { kind: "done", completion };
    },
  };
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
