import { readFile } from "node:fs/promises";

import { OpenAPIHono } from "@hono/zod-openapi";
import { swaggerUI } from "@hono/swagger-ui";

import type { Settings } from "./config.ts";
import { estimationsRouter } from "./routers/estimations.ts";
import type { Estimator } from "./services/llm-service.ts";

const API_PREFIX = "/api/v1";
const INDEX_HTML = new URL("static/index.html", import.meta.url);

export function createApp({ settings, estimator }: { settings: Settings; estimator: Estimator }) {
  const app = new OpenAPIHono();
  app.route(API_PREFIX, estimationsRouter({ estimator, provider: settings.llmProvider }));
  app.get("/health", (c) => c.json({ status: "ok", environment: settings.appEnv, provider: settings.llmProvider }));
  app.get("/", async (c) => c.html(await readFile(INDEX_HTML, "utf8")));
  app.get("/docs", swaggerUI({ url: "/openapi.json" }));

  app.doc("/openapi.json", {
    openapi: "3.0.0",
    info: {
      title: "Estimador CAG",
      description:
        "Genera estimaciones de proyectos de software a partir de la transcripción de una " +
        "reunión con el cliente. Arquitectura CAG: estimaciones previas inyectadas en el prompt.",
      version: "0.1.0",
    },
  });
  return app;
}
