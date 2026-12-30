/**
 * Caché semántica: dos peticiones son "la misma" si comparten bucket y sus textos se parecen lo bastante.
 *
 * El bucket es la parte determinista de la clave: todo lo que cambia la respuesta y no se embebe (versión del
 * prompt, modelo de embeddings, LLM, los selects del formulario y un hash de los proyectos de referencia o
 * los adjuntos). Si algo de eso difiere, nunca se comparte entrada, por mucho que se parezcan los textos.
 * Dentro del bucket, acierto si la similitud coseno llega a SEMANTIC_CACHE_THRESHOLD.
 *
 * Un fallo del embedding o del Store es un fallo de caché (queda en el log), nunca una petición fallida.
 */

import { createHash } from "node:crypto";

import OpenAI from "openai";
import { z } from "zod";

import { errorMessage, log } from "../log.ts";
import { recordCall, startWire } from "../observe.ts";
import type { Neighbor, Store } from "./store.ts";

export type Embed = (text: string) => Promise<number[]>;

/** El resultado de buscar: el valor si hubo acierto y cómo guardar la respuesta nueva si no. */
export type SemanticLookup = {
  readonly hit: string | null;
  /** Guarda `value` con el embedding de esta búsqueda, sin volver a embeber. Si el embedding falló, no hace nada. */
  save(value: string): Promise<void>;
};

export type SemanticCache = {
  /** `parts` son los valores del bucket; el modelo de embeddings lo añade la caché. */
  lookup(text: string, parts: Readonly<Record<string, string>>): Promise<SemanticLookup>;
};

const MISS: SemanticLookup = { hit: null, save: async () => {} };

/** Un hash corto en hex: cabe en un TAG de RediSearch sin escapar nada. Las partes legibles van al log. */
const hashParts = (parts: Readonly<Record<string, string>>) =>
  createHash("sha256")
    .update(JSON.stringify(Object.entries(parts).sort(([a], [b]) => a.localeCompare(b))))
    .digest("hex")
    .slice(0, 16);

export function createSemanticCache({
  store,
  embed,
  embeddingModel,
  threshold,
  ttlSeconds,
  logOnly,
}: {
  store: Store;
  embed: Embed;
  embeddingModel: string;
  threshold: number;
  ttlSeconds: number;
  /** Busca y registra la similitud, pero nunca sirve: para calibrar el umbral con tráfico real. */
  logOnly: boolean;
}): SemanticCache {
  return {
    async lookup(text, requestParts) {
      const parts = { ...requestParts, embedding_model: embeddingModel };
      const bucket = hashParts(parts);
      const fields = { bucket, ...parts, threshold, log_only: logOnly };

      let vector: number[];
      try {
        vector = await embed(text);
      } catch (error) {
        log("warning", "semantic_cache_lookup", { ...fields, outcome: "error", stage: "embedding", error: errorMessage(error) });
        return MISS;
      }
      const save = async (value: string) => {
        try {
          await store.add(bucket, vector, value, ttlSeconds);
        } catch (error) {
          log("warning", "semantic_cache_write_failed", { bucket, error: errorMessage(error) });
        }
      };

      let neighbor: Neighbor | null;
      try {
        neighbor = await store.nearest(bucket, vector);
      } catch (error) {
        log("warning", "semantic_cache_lookup", { ...fields, outcome: "error", stage: "store", error: errorMessage(error) });
        return { hit: null, save };
      }
      const above = neighbor !== null && neighbor.similarity >= threshold;
      // log_only: el acierto que se habría servido; miss: bucket vacío o por debajo del umbral.
      const outcome = !above ? "miss" : logOnly ? "log_only" : "hit";
      const similarity = neighbor ? Math.round(neighbor.similarity * 10_000) / 10_000 : null;
      log("info", "semantic_cache_lookup", { ...fields, outcome, similarity });
      return { hit: outcome === "hit" ? (neighbor?.value ?? null) : null, save };
    },
  };
}

// OpenRouter añade usage.cost, que no está en los tipos del SDK.
const OpenRouterUsage = z.object({ prompt_tokens: z.number(), cost: z.number().optional() });

/**
 * Embeddings con el SDK de OpenAI contra OPENAI_BASE_URL (OpenRouter). Deja un `embedding` en el log con
 * tokens, coste y latencia, y un CallRecord en el turno: cada búsqueda lo paga, acierte o no.
 */
export function openAIEmbeddings({ apiKey, baseURL, model }: { apiKey: string; baseURL: string; model: string }): Embed {
  // Un embedding tarda 50-300 ms; si tarda segundos, mejor un fallo de caché que una petición esperando.
  const timeoutMs = 5000;
  const client = new OpenAI({ apiKey, baseURL, timeout: timeoutMs, maxRetries: 0 });
  return async (text) => {
    const started = performance.now();
    const wire = startWire(text);
    const { data: response, response: http } = await client.embeddings.create({ model, input: text }).withResponse();
    const usage = OpenRouterUsage.safeParse(response.usage);
    recordCall({
      role: "embedding",
      attempt: 1,
      provider: "openai",
      model,
      prompt_tokens: usage.success ? usage.data.prompt_tokens : null,
      completion_tokens: null,
      cost_usd: usage.success ? (usage.data.cost ?? null) : null,
      ...wire(http, response.usage, null),
    });
    const vector = response.data[0]?.embedding;
    if (!vector) throw new Error(`${model} no devolvió ningún embedding`);
    log("info", "embedding", {
      model,
      dimensions: vector.length,
      input_tokens: usage.success ? usage.data.prompt_tokens : null,
      cost_usd: usage.success ? (usage.data.cost ?? null) : null,
      latency_ms: Math.round(performance.now() - started),
    });
    return vector;
  };
}
