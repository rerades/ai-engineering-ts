/**
 * Lo que los SDK mandan de verdad por HTTP, y cómo se comportan los reintentos y el fallback.
 * Un servidor local hace de OpenAI y de Anthropic a través de *_BASE_URL, así que el código de
 * los proveedores es el de producción. Cada test usa su propio prefijo de URL (/p1, /f1…) para
 * que el servidor sepa qué comportamiento simular y cuente las peticiones de cada "proveedor".
 */

import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { after, test } from "node:test";

import { parseSettings } from "../app/config.ts";
import { renderEstimationPrompt } from "../app/prompts/loader.ts";
import { EstimationResult } from "../app/schemas.ts";
import { type Completion, createProvider, ProvidersUnavailableError, type StreamItem } from "../app/services/providers.ts";
import { estimationRequest } from "./fake-provider.ts";
import { StructuredOutputError, streamStructured } from "../app/services/structured.ts";

const sse = (events: [event: string | null, data: unknown][]) =>
  events.map(([event, data]) => `${event ? `event: ${event}\n` : ""}data: ${typeof data === "string" ? data : JSON.stringify(data)}\n\n`).join("");

const chunk = { id: "1", object: "chat.completion.chunk", created: 0, model: "fake-openai" };
const OPENAI_STREAM = sse([
  [null, { ...chunk, choices: [{ index: 0, delta: { role: "assistant", content: "ok" }, finish_reason: null }] }],
  [null, { ...chunk, choices: [], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }],
  [null, "[DONE]"],
]);

const ANTHROPIC_STREAM = sse([
  [
    "message_start",
    {
      type: "message_start",
      message: {
        id: "1",
        type: "message",
        role: "assistant",
        model: "fake-anthropic",
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: 1, output_tokens: 0 },
      },
    },
  ],
  ["content_block_start", { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }],
  ["content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "ok" } }],
  ["content_block_stop", { type: "content_block_stop", index: 0 }],
  ["message_delta", { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 1 } }],
  ["message_stop", { type: "message_stop" }],
]);

/** Claude se niega: sin texto y con stop_reason "refusal". */
const ANTHROPIC_REFUSAL = sse([
  [
    "message_start",
    {
      type: "message_start",
      message: {
        id: "2",
        type: "message",
        role: "assistant",
        model: "fake-anthropic",
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: 1, output_tokens: 0 },
      },
    },
  ],
  ["message_delta", { type: "message_delta", delta: { stop_reason: "refusal", stop_sequence: null }, usage: { output_tokens: 1 } }],
  ["message_stop", { type: "message_stop" }],
]);

type Mode = "ok" | "500" | "hang" | "refusal";
const modes = new Map<string, Mode>(); // prefijo → qué simula; sin entrada, "ok"
const requests = new Map<string, number>();
type Body = { system?: unknown; messages: unknown; stream?: unknown; response_format?: unknown; output_config?: unknown };
const bodies = new Map<string, Body>();

const server = createServer(async (req, res) => {
  const chunks: Buffer[] = [];
  for await (const part of req) chunks.push(part as Buffer);
  const url = req.url ?? "";
  const prefix = url.split("/")[1] ?? "";
  requests.set(prefix, (requests.get(prefix) ?? 0) + 1);
  bodies.set(prefix, JSON.parse(Buffer.concat(chunks).toString("utf8")));
  const mode = modes.get(prefix) ?? "ok";
  if (mode === "hang") return; // no contesta nunca: solo el timeout del SDK lo corta
  if (mode === "500") {
    // retry-after-ms: los SDK lo respetan, así el reintento no espera el backoff por defecto
    res.writeHead(500, { "Content-Type": "application/json", "retry-after-ms": "1" }).end(JSON.stringify({ error: { message: "caído" } }));
    return;
  }
  const body = mode === "refusal" ? ANTHROPIC_REFUSAL : url.endsWith("/chat/completions") ? OPENAI_STREAM : ANTHROPIC_STREAM;
  res.writeHead(200, { "Content-Type": "text/event-stream" }).end(body);
});
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
after(() => {
  server.closeAllConnections();
  server.close();
});
const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

const { system, user } = renderEstimationPrompt(estimationRequest("Una web con formulario de contacto y blog"));
const prompt = { system, messages: [{ role: "user" as const, content: user }] };

/** Primario OpenAI en /<primary>, respaldo Anthropic en /<fallback>. */
const withBoth = (primary: string, fallback: string, env: Record<string, string> = {}) =>
  parseSettings({
    OPENAI_API_KEY: "fake",
    OPENAI_BASE_URL: `${baseUrl}/${primary}/v1`,
    FALLBACK_PROVIDER: "anthropic",
    FALLBACK_MODEL: "claude-haiku-5-5",
    ANTHROPIC_API_KEY: "fake",
    ANTHROPIC_BASE_URL: `${baseUrl}/${fallback}`,
    ...env,
  });

async function complete(stream: AsyncGenerator<StreamItem>): Promise<Completion> {
  for await (const item of stream) if (item.kind === "done") return item.completion;
  throw new Error("el stream terminó sin Completion");
}

test("OpenAI recibe el system y los mensajes por separado, en streaming", async () => {
  await complete(createProvider(parseSettings({ OPENAI_API_KEY: "fake", OPENAI_BASE_URL: `${baseUrl}/o1/v1` })).stream(prompt, EstimationResult));
  assert.deepEqual(bodies.get("o1")?.messages, [
    { role: "system", content: system },
    { role: "user", content: user },
  ]);
  assert.equal(bodies.get("o1")?.stream, true);
});

test("Anthropic recibe el system en su campo y el user como único mensaje", async () => {
  const settings = parseSettings({ LLM_PROVIDER: "anthropic", ANTHROPIC_API_KEY: "fake", ANTHROPIC_BASE_URL: `${baseUrl}/a1` });
  await complete(createProvider(settings).stream(prompt, EstimationResult));
  assert.equal(bodies.get("a1")?.system, system);
  assert.deepEqual(bodies.get("a1")?.messages, [{ role: "user", content: user }]);
});

test("un 500 del primario se reintenta una vez (LLM_RETRIES=1) y después responde el respaldo", async () => {
  modes.set("p1", "500");
  const completion = await complete(createProvider(withBoth("p1", "f1")).stream(prompt, EstimationResult));
  assert.equal(requests.get("p1"), 2, "la petición original y un reintento");
  assert.equal(requests.get("f1"), 1);
  assert.deepEqual([completion.text, completion.provider, completion.model], ["ok", "anthropic", "fake-anthropic"]);
});

test("LLM_RETRIES=0 pasa al respaldo sin reintentar", async () => {
  modes.set("p2", "500");
  await complete(createProvider(withBoth("p2", "f2", { LLM_RETRIES: "0" })).stream(prompt, EstimationResult));
  assert.equal(requests.get("p2"), 1);
});

test("si el primario y el respaldo dan 500, ProvidersUnavailableError", async () => {
  modes.set("p3", "500").set("f3", "500");
  await assert.rejects(complete(createProvider(withBoth("p3", "f3")).stream(prompt, EstimationResult)), ProvidersUnavailableError);
  assert.deepEqual([requests.get("p3"), requests.get("f3")], [2, 2], "cada uno con su reintento");
});

test("LLM_TIMEOUT corta al primario que no contesta y responde el respaldo", async () => {
  modes.set("p4", "hang");
  const started = performance.now();
  const completion = await complete(createProvider(withBoth("p4", "f4", { LLM_TIMEOUT: "0.2", LLM_RETRIES: "0" })).stream(prompt, EstimationResult));
  assert.equal(completion.provider, "anthropic");
  assert.ok(performance.now() - started < 2000, "el timeout es de 0,2 s, no el de 10 min del SDK");
});

test("OpenAI recibe el esquema como response_format json_schema estricto", async () => {
  await complete(createProvider(parseSettings({ OPENAI_API_KEY: "fake", OPENAI_BASE_URL: `${baseUrl}/o2/v1` })).stream(prompt, EstimationResult));
  const format = bodies.get("o2")?.response_format as { type: string; json_schema: { name: string; strict: boolean; schema: { properties: object } } };
  assert.equal(format.type, "json_schema");
  assert.deepEqual([format.json_schema.name, format.json_schema.strict], ["estimation", true]);
  assert.ok("phases" in format.json_schema.schema.properties);
});

test("Anthropic recibe el esquema en output_config.format, sin lo que su API no admite", async () => {
  const settings = parseSettings({ LLM_PROVIDER: "anthropic", ANTHROPIC_API_KEY: "fake", ANTHROPIC_BASE_URL: `${baseUrl}/a2` });
  await complete(createProvider(settings).stream(prompt, EstimationResult));
  const format = (bodies.get("a2")!.output_config as { format: { type: string; schema: object } }).format;
  assert.equal(format.type, "json_schema");
  assert.ok(JSON.stringify(format.schema).includes('"phases"'));
  assert.doesNotMatch(JSON.stringify(format.schema), /"(minLength|maxLength|minimum|maximum)":/, "zodOutputFormat las quita");
});

test("los reintentos de validación llegan como conversación: user, assistant, user", async () => {
  const conversation = {
    system,
    messages: [
      { role: "user" as const, content: user },
      { role: "assistant" as const, content: "{mal}" },
      { role: "user" as const, content: "corrige esto" },
    ],
  };
  await complete(createProvider(parseSettings({ OPENAI_API_KEY: "fake", OPENAI_BASE_URL: `${baseUrl}/o3/v1` })).stream(conversation, EstimationResult));
  assert.deepEqual(bodies.get("o3")?.messages, [{ role: "system", content: system }, ...conversation.messages]);
  const settings = parseSettings({ LLM_PROVIDER: "anthropic", ANTHROPIC_API_KEY: "fake", ANTHROPIC_BASE_URL: `${baseUrl}/a3` });
  await complete(createProvider(settings).stream(conversation, EstimationResult));
  assert.deepEqual(bodies.get("a3")?.messages, conversation.messages);
});

test("una negativa del modelo es un intento fallido: se reintenta con el error, no cambia de proveedor y acaba en StructuredOutputError", async () => {
  modes.set("r1", "refusal");
  const settings = parseSettings({
    LLM_PROVIDER: "anthropic",
    ANTHROPIC_API_KEY: "fake",
    ANTHROPIC_BASE_URL: `${baseUrl}/r1`,
    FALLBACK_PROVIDER: "openai",
    FALLBACK_MODEL: "gpt-4o-mini",
    OPENAI_API_KEY: "fake",
    OPENAI_BASE_URL: `${baseUrl}/r2/v1`,
  });
  const events: string[] = [];
  await assert.rejects(async () => {
    for await (const event of streamStructured(createProvider(settings), prompt, EstimationResult, 2)) events.push(event.kind);
  }, StructuredOutputError);
  assert.deepEqual(events, ["retry"]);
  assert.equal(requests.get("r1"), 2, "un intento por cada STRUCTURED_MAX_ATTEMPTS");
  assert.equal(requests.get("r2"), undefined, "el respaldo no se llama");
  const [, assistant, correction] = bodies.get("r1")!.messages as { role: string; content: string }[];
  assert.ok(assistant?.content, "Anthropic rechaza un mensaje assistant vacío");
  assert.match(correction?.content ?? "", /se negó a responder/);
});
