/**
 * La observación por turno (app/observe.ts): un CallRecord por llamada con su rol, un turn_observed por turno en el
 * log y en GET /sessions/{id}, y turnos simultáneos que no se mezclan. La última parte usa los SDK de verdad contra
 * un servidor local, para leer estado HTTP, cabeceras de rate limit y tokens cacheados como llegarían.
 */

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { after, test } from "node:test";

import { createSemanticCache, openAIEmbeddings } from "../app/cache/semantic.ts";
import { MemoryStore } from "../app/cache/store.ts";
import { parseSettings } from "../app/config.ts";
import { createApp } from "../app/main.ts";
import { TurnObserved } from "../app/observe.ts";
import { createEstimator } from "../app/services/llm-service.ts";
import { createProvider } from "../app/services/providers.ts";
import { ConversationSummary, EMPTY_METADATA, ProjectMetadata } from "../app/sessions.ts";
import { FAKE_RESULT, RespondingProvider } from "./fake-provider.ts";

const FORM = { project_type: "mobile_app", detail_level: "medium", output_format: "phases_table" } as const;

function fakeLLM() {
  return new RespondingProvider((prompt, format) => {
    if (format === ProjectMetadata) return JSON.stringify(EMPTY_METADATA);
    if (format === ConversationSummary) return JSON.stringify({ summary: "Resumen de lo anterior." });
    return JSON.stringify(FAKE_RESULT);
  });
}

type App = ReturnType<typeof createApp>;

async function createSession(app: App): Promise<string> {
  return (await (await app.request("/api/v1/sessions", { method: "POST" })).json()).session_id;
}

async function turn(app: App, sessionId: string, transcript: string) {
  const body = new FormData();
  body.set("transcript", transcript);
  for (const [key, value] of Object.entries(FORM)) body.set(key, value);
  const response = await app.request(`/api/v1/sessions/${sessionId}/estimate`, { method: "POST", body });
  assert.equal(response.status, 200);
}

const observedOf = async (app: App, sessionId: string) =>
  TurnObserved.parse((await (await app.request(`/api/v1/sessions/${sessionId}`)).json()).last_turn_observed);

test("un turno que saca otro de la ventana deja tres llamadas: la estimación y, a la vez, metadatos y resumen", async () => {
  const settings = parseSettings({ OPENAI_API_KEY: "fake", SESSION_MAX_TURNS: "1" });
  const app = createApp({ settings, estimator: createEstimator({ settings, provider: fakeLLM() }) });
  const id = await createSession(app);
  await turn(app, id, "Turno 1: una app para los partes de obra de una empresa de reformas");
  await turn(app, id, "Turno 2: que funcione sin conexión en los sótanos y envíe al volver la señal");

  const observed = await observedOf(app, id);
  assert.equal(observed.turn_index, 2);
  assert.equal(observed.error, null);
  assert.equal(observed.calls[0]?.role, "estimator", "la estimación va antes que las dos de después");
  assert.deepEqual(observed.calls.map(({ role }) => role).sort(), ["estimator", "metadata", "summarizer"]);
  assert.equal(observed.calls_per_turn, 3);
  // El proveedor falso cobra 10 tokens de entrada, 5 de salida y 0,001 USD por llamada.
  assert.equal(observed.tokens_in, 30);
  assert.equal(observed.tokens_out, 15);
  assert.ok(Math.abs(observed.cost_usd - 0.003) < 1e-12);
  assert.equal(observed.cost_complete, true);
  assert.deepEqual(Object.keys(observed.cost_by_role).sort(), ["estimator", "metadata", "summarizer"]);
  assert.equal(observed.messages_in_window, 2);
  assert.equal(observed.summary_chars, "Resumen de lo anterior.".length);
  assert.equal(observed.cache_hit_kind, "none");
  assert.equal(observed.last_resolved_tier, "default");
});

test("cada turno emite un único turn_observed en el log, con el mismo contenido que GET /sessions/{id}", async () => {
  const settings = parseSettings({ OPENAI_API_KEY: "fake" });
  const app = createApp({ settings, estimator: createEstimator({ settings, provider: fakeLLM() }) });
  const id = await createSession(app);
  const lines: string[] = [];
  const write = process.stdout.write;
  process.stdout.write = ((chunk: string) => (lines.push(chunk), true)) as typeof process.stdout.write;
  try {
    await turn(app, id, "Una web para reservar clases en una academia de idiomas");
  } finally {
    process.stdout.write = write;
  }
  const events = lines.map((line) => JSON.parse(line)).filter(({ event }) => event === "turn_observed");
  assert.equal(events.length, 1);
  const { timestamp: _t, level: _l, event: _e, ...logged } = events[0];
  assert.deepEqual(TurnObserved.parse(logged), await observedOf(app, id));
});

test("turnos simultáneos de sesiones distintas no se mezclan las llamadas", async () => {
  const settings = parseSettings({ OPENAI_API_KEY: "fake" });
  const provider = fakeLLM();
  const app = createApp({ settings, estimator: createEstimator({ settings, provider }) });
  const ids = await Promise.all(Array.from({ length: 8 }, () => createSession(app)));
  await Promise.all(ids.map((id, n) => turn(app, id, `Ráfaga ${n}: una app de partes de obra con firma del cliente`)));
  assert.equal(provider.calls.length, 16, "dos llamadas por turno");
  for (const id of ids) assert.deepEqual((await observedOf(app, id)).calls.map(({ role }) => role).sort(), ["estimator", "metadata"]);
});

test("un turno que falla también queda observado, con las llamadas que se pagaron y el error", async () => {
  const settings = parseSettings({ OPENAI_API_KEY: "fake", STRUCTURED_MAX_ATTEMPTS: "2" });
  const provider = new RespondingProvider(() => "esto no es json");
  const app = createApp({ settings, estimator: createEstimator({ settings, provider }) });
  const id = await createSession(app);
  const body = new FormData();
  body.set("transcript", "Una app para los partes de obra de una empresa de reformas");
  for (const [key, value] of Object.entries(FORM)) body.set(key, value);
  assert.equal((await app.request(`/api/v1/sessions/${id}/estimate`, { method: "POST", body })).status, 502);
  const observed = await observedOf(app, id);
  assert.match(observed.error ?? "", /no cumplió el esquema/);
  assert.deepEqual(
    observed.calls.map(({ role, attempt }) => [role, attempt]),
    [
      ["estimator", 1],
      ["estimator", 2],
    ],
  );
});

// --- Con los SDK de verdad: un servidor local hace de OpenRouter (chat y embeddings). ---

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");
const received: { path: string; messagesSha: string | null }[] = [];

const server = createServer(async (req, res) => {
  const chunks: Buffer[] = [];
  for await (const part of req) chunks.push(part as Buffer);
  const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  received.push({ path: req.url ?? "", messagesSha: body.messages ? sha256(JSON.stringify(body.messages)) : null });
  const headers = { "x-ratelimit-remaining-requests": "99", "x-ratelimit-limit-tokens": "200000", "x-request-id": "r1" };
  if (req.url?.endsWith("/embeddings")) {
    res.writeHead(200, { "Content-Type": "application/json", ...headers });
    res.end(
      JSON.stringify({
        object: "list",
        model: "emb",
        data: [{ object: "embedding", index: 0, embedding: [1, 0] }],
        usage: { prompt_tokens: 12, total_tokens: 12, cost: 0.00001 },
      }),
    );
    return;
  }
  const isMetadata = JSON.stringify(body.response_format).includes("project_name");
  const text = JSON.stringify(isMetadata ? EMPTY_METADATA : FAKE_RESULT);
  const chunk = { id: "1", object: "chat.completion.chunk", created: 0, model: "served-model" };
  const usage = { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120, prompt_tokens_details: { cached_tokens: 64 }, cost: 0.0002 };
  res.writeHead(200, { "Content-Type": "text/event-stream", ...headers });
  res.end(
    [
      { ...chunk, choices: [{ index: 0, delta: { role: "assistant", content: text }, finish_reason: null }] },
      { ...chunk, choices: [], usage },
    ]
      .map((data) => `data: ${JSON.stringify(data)}\n\n`)
      .join("") + "data: [DONE]\n\n",
  );
});
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
after(() => {
  server.closeAllConnections();
  server.close();
});
const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;

test("con el SDK de OpenAI: estado HTTP, rate limit, tokens cacheados, coste y el hash de lo que se envió, también del embedding", async () => {
  const settings = parseSettings({ OPENAI_API_KEY: "fake", OPENAI_BASE_URL: baseUrl, LLM_RETRIES: "0" });
  const store = new MemoryStore();
  const embed = openAIEmbeddings({ apiKey: "fake", baseURL: baseUrl, model: "emb" });
  const semanticCache = createSemanticCache({ store, embed, embeddingModel: "emb", ...settings.semanticCache });
  const app = createApp({ settings, estimator: createEstimator({ settings, provider: createProvider(settings), store, semanticCache }) });
  const id = await createSession(app);
  await turn(app, id, "Una app para los partes de obra de una empresa de reformas");

  const { calls, cost_usd, tokens_in, cost_complete } = await observedOf(app, id);
  assert.deepEqual(
    calls.map(({ role }) => role),
    ["embedding", "estimator", "metadata"],
  );
  const [embedding, estimator] = calls;
  assert.equal(embedding?.http_status, 200);
  assert.equal(embedding?.prompt_tokens, 12);
  assert.equal(embedding?.cost_usd, 0.00001);
  assert.equal(estimator?.http_status, 200);
  assert.equal(estimator?.model, "served-model");
  assert.equal(estimator?.cached_tokens, 64);
  assert.equal(estimator?.cost_usd, 0.0002);
  assert.deepEqual(estimator?.rate_limit, { "x-ratelimit-remaining-requests": "99", "x-ratelimit-limit-tokens": "200000" });
  assert.deepEqual((estimator!.raw_usage as { prompt_tokens_details: unknown }).prompt_tokens_details, { cached_tokens: 64 });
  const chat = received.filter(({ path }) => path.endsWith("/chat/completions"));
  assert.equal(estimator?.prompt_sha256, chat[0]?.messagesSha, "el hash es el de los mensajes que llegaron al servidor");
  assert.ok(estimator?.started_at && estimator.ended_at && estimator.started_at <= estimator.ended_at);
  assert.equal(tokens_in, 12 + 100 + 100);
  assert.ok(Math.abs(cost_usd - (0.00001 + 0.0002 + 0.0002)) < 1e-12);
  assert.equal(cost_complete, true);
});

test("MEMORY_ABLATION=window_only: el modelo no ve metadatos, resumen ni anclados; el baseline sí", async () => {
  const lastEstimatorPrompt = async (ablation: "none" | "window_only") => {
    let seen = "";
    const provider = new RespondingProvider((prompt, format) => {
      if (format === ProjectMetadata) return JSON.stringify({ ...EMPTY_METADATA, project_name: "Nimbus" });
      if (format === ConversationSummary) return JSON.stringify({ summary: "Resumen Zeta de lo anterior." });
      seen = JSON.stringify(prompt);
      return JSON.stringify(FAKE_RESULT);
    });
    const settings = parseSettings({ OPENAI_API_KEY: "fake", SESSION_MAX_TURNS: "1", MEMORY_ABLATION: ablation });
    const app = createApp({ settings, estimator: createEstimator({ settings, provider }) });
    const id = await createSession(app);
    await turn(app, id, "Turno 1: hemos firmado el NDA con el cliente para la app de partes de obra");
    await turn(app, id, "Turno 2: que funcione sin conexión en los sótanos y envíe al volver la señal");
    await turn(app, id, "Turno 3: los encargados firman el parte en la tablet del jefe de obra");
    await turn(app, id, "Turno 4: añadid un panel para la oficina con las horas por obra");
    return seen;
  };
  const baseline = await lastEstimatorPrompt("none");
  const ablated = await lastEstimatorPrompt("window_only");
  for (const memory of ["Nimbus", "Resumen Zeta", "firmado el NDA"]) {
    assert.ok(baseline.includes(memory), `el baseline tiene que ver ${memory}`);
    assert.ok(!ablated.includes(memory), `window_only no puede ver ${memory}`);
  }
  assert.ok(ablated.includes("Turno 3"), "la ventana literal sigue entrando");
});
