import { serve } from "@hono/node-server";

import { getSettings } from "./config.ts";
import { createApp } from "./main.ts";
import { createEstimator } from "./services/llm-service.ts";
import { createProvider } from "./services/providers.ts";

const settings = getSettings();
const app = createApp({ settings, estimator: createEstimator({ settings, provider: createProvider(settings) }) });

serve({ fetch: app.fetch, port: settings.port }, ({ port }) => {
  process.stdout.write(`Estimador CAG en http://localhost:${port} (docs en /docs)\n`);
});
