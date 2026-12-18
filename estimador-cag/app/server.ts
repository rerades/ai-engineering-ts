import { serve } from "@hono/node-server";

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
const app = createApp({ settings, estimator: createEstimator({ settings, provider: createProvider(settings), moderate }) });

serve({ fetch: app.fetch, port: settings.port }, ({ port }) => {
  process.stdout.write(`Estimador CAG en http://localhost:${port} (docs en /docs)\n`);
});
