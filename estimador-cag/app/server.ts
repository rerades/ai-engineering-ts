import { serve } from "@hono/node-server";

import { createSemanticCache, openAIEmbeddings } from "./cache/semantic.ts";
import { connectRedisStore, MemoryStore } from "./cache/store.ts";
import { getSettings } from "./config.ts";
import { createApp } from "./main.ts";
import { openAIModeration } from "./guardrails/input.ts";
import { log } from "./log.ts";
import { createEstimator } from "./services/llm-service.ts";
import { createProvider } from "./services/providers.ts";

const settings = getSettings();
const { moderationApiKey: apiKey, llmTimeoutMs: timeoutMs } = settings;
if (!apiKey) log("warning", "moderation_disabled", { reason: "Sin OPENAI_MODERATION_API_KEY no se modera la entrada" });
if (settings.guardrailsLogOnly) log("warning", "guardrails_log_only", { reason: "GUARDRAILS_LOG_ONLY: los guardarraíles registran, pero no bloquean" });
const moderate = apiKey ? openAIModeration({ apiKey, timeoutMs }) : undefined;

// Las dos cachés comparten Store: Redis si hay REDIS_URL (si no conecta, el servidor no arranca), si no la memoria.
const store = settings.redisUrl ? await connectRedisStore(settings.redisUrl) : new MemoryStore();
if (!settings.redisUrl) log("warning", "cache_in_memory", { reason: "Sin REDIS_URL las cachés viven en este proceso y se pierden al reiniciar" });
const { embeddings, semanticCache: semantic } = settings;
const semanticCache = embeddings
  ? createSemanticCache({ store, embed: openAIEmbeddings({ ...embeddings, baseURL: embeddings.baseUrl }), embeddingModel: embeddings.model, ...semantic })
  : undefined;
if (!embeddings) log("warning", "semantic_cache_disabled", { reason: "Sin OPENAI_API_KEY no hay embeddings ni caché semántica" });
if (embeddings && semantic.logOnly)
  log("warning", "semantic_cache_log_only", { reason: "SEMANTIC_CACHE_LOG_ONLY: busca y registra la similitud, pero no sirve" });

const criticProvider = createProvider(settings, settings.criticModel); // Actor-Critic-Boss: el Critic con CRITIC_MODEL
const app = createApp({
  settings,
  estimator: createEstimator({ settings, provider: createProvider(settings), criticProvider, moderate, store, semanticCache }),
});

serve({ fetch: app.fetch, port: settings.port }, ({ port }) => {
  process.stdout.write(`Estimador CAG en http://localhost:${port} (docs en /docs)\n`);
});
