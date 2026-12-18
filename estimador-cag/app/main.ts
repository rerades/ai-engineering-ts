import { readFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";

import { OpenAPIHono } from "@hono/zod-openapi";
import { swaggerUI } from "@hono/swagger-ui";

import type { Settings } from "./config.ts";
import { estimationsRouter } from "./routers/estimations.ts";
import { sessionsRouter } from "./routers/sessions.ts";
import { SessionStore } from "./sessions.ts";
import type { Estimator } from "./services/llm-service.ts";

const API_PREFIX = "/api/v1";
const INDEX_HTML = new URL("static/index.html", import.meta.url);
const CLIENT_TS = new URL("static/client.ts", import.meta.url);

export function createApp({ settings, estimator }: { settings: Settings; estimator: Estimator }) {
  const app = new OpenAPIHono();
  app.route(API_PREFIX, estimationsRouter({ estimator }));
  app.route(API_PREFIX, sessionsRouter({ estimator, store: new SessionStore(settings.sessionMaxTurns), settings }));
  app.get("/health", (c) => c.json({ status: "ok", environment: settings.appEnv, provider: settings.primary.provider }));
  app.get("/", async (c) => c.html(await readFile(INDEX_HTML, "utf8")));
  // El navegador no ejecuta TypeScript: se le quitan los tipos, sin paso de build. Se relee en cada petición, como index.html.
  // ponytail: stripTypeScriptTypes es experimental en Node 26 (avisa una vez por stderr); pasar a esbuild si hace falta bundling.
  app.get("/client.js", async (c) =>
    c.body(stripTypeScriptTypes(await readFile(CLIENT_TS, "utf8")), 200, { "Content-Type": "text/javascript; charset=utf-8" }),
  );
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
