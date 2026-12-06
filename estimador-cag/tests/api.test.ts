import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

import { parseSettings } from "../app/config.ts";
import { createApp } from "../app/main.ts";
import { createEstimator } from "../app/services/llm-service.ts";
import { FAILING_TRANSCRIPT, FAKE_TEXT_PARTS, FakeProvider } from "./fake-provider.ts";

const contract = JSON.parse(await readFile(new URL("golden/api-contract.json", import.meta.url), "utf8"));
const systemPrompt = await readFile(new URL("golden/system-prompt.md", import.meta.url), "utf8");

function makeApp() {
  const settings = parseSettings({ OPENAI_API_KEY: "fake" });
  return createApp({ settings, estimator: createEstimator({ settings, provider: new FakeProvider() }) });
}

const shape = (body: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(body).map(([key, value]) => [key, value === null ? "null" : typeof value]));

const post = (app: ReturnType<typeof makeApp>, path: string, transcription: string) =>
  app.request(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ transcription }) });

async function sseEvents(response: Response): Promise<{ event: string; data: unknown }[]> {
  return (await response.text())
    .split("\n\n")
    .filter(Boolean)
    .map((block) => {
      const match = /^event: (.+)\ndata: (.+)$/.exec(block);
      assert.ok(match, `evento SSE mal formado: ${block}`);
      const [, event = "", data = ""] = match;
      return { event, data: JSON.parse(data) };
    });
}

test("GET /health tiene el contrato de Python", async () => {
  const response = await makeApp().request("/health");
  assert.equal(response.status, contract.health.status);
  assert.deepEqual(shape(await response.json()), contract.health.shape);
});

test("POST /api/v1/estimate tiene el contrato de Python, incluida la caché", async () => {
  const app = makeApp();
  const first = await post(app, "/api/v1/estimate", "transcripción A");
  assert.equal(first.status, contract.estimate.status);
  const body = await first.json();
  assert.deepEqual(shape(body), contract.estimate.shape);
  assert.ok(!Number.isNaN(Date.parse(body.created_at)), "created_at es una fecha ISO");
  assert.equal((await (await post(app, "/api/v1/estimate", "transcripción A")).json()).cached, contract.estimate.cached_again);
});

test("un fallo del LLM es un 502 con el mismo detail que Python", async () => {
  const response = await post(makeApp(), "/api/v1/estimate", FAILING_TRANSCRIPT);
  assert.equal(response.status, contract.llm_failure.status);
  assert.deepEqual(await response.json(), contract.llm_failure.body);
});

test("una transcripción vacía es un 422 que señala body.transcription", async () => {
  for (const path of ["/api/v1/estimate", "/api/v1/estimate/stream"]) {
    const response = await post(makeApp(), path, "");
    assert.equal(response.status, contract.invalid.status, path);
    assert.deepEqual((await response.json()).detail[0].loc, contract.invalid.loc, path);
  }
});

test("un JSON malformado es un 422 json_invalid, como en FastAPI", async () => {
  const response = await makeApp().request("/api/v1/estimate", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{mal" });
  assert.equal(response.status, 422);
  assert.equal((await response.json()).detail[0].type, "json_invalid");
});

test("POST /api/v1/estimate/stream emite el texto a trozos y termina con el cuerpo de /estimate", async () => {
  const response = await post(makeApp(), "/api/v1/estimate/stream", "transcripción A");
  assert.equal(response.headers.get("content-type"), "text/event-stream");
  const events = await sseEvents(response);
  const done = events.at(-1);
  assert.deepEqual(events.slice(0, -1), FAKE_TEXT_PARTS.map((text) => ({ event: "text", data: text })));
  assert.equal(done?.event, "done");
  assert.ok(done && typeof done.data === "object" && done.data !== null);
  assert.deepEqual(shape(done.data as Record<string, unknown>), contract.estimate.shape);
});

test("un fallo del LLM en el stream termina con un evento error", async () => {
  const events = await sseEvents(await post(makeApp(), "/api/v1/estimate/stream", FAILING_TRANSCRIPT));
  assert.deepEqual(events, [{ event: "error", data: contract.llm_failure.body }]);
});

test("GET /api/v1/context expone el system prompt que recibe el modelo", async () => {
  const body = await (await makeApp().request("/api/v1/context")).json();
  assert.equal(body.system_prompt, systemPrompt);
  assert.equal(body.examples.length, 3);
});

test("/docs y /openapi.json describen las rutas", async () => {
  const app = makeApp();
  assert.equal((await app.request("/docs")).status, 200);
  const spec = await (await app.request("/openapi.json")).json();
  assert.deepEqual(Object.keys(spec.paths).sort(), ["/api/v1/context", "/api/v1/estimate", "/api/v1/estimate/stream"]);
});
