/**
 * Lo que los SDK mandan de verdad por HTTP. Un servidor local hace de OpenAI y de Anthropic
 * a través de *_BASE_URL, así que el código de los proveedores es el de producción.
 */

import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { after, test } from "node:test";

import { parseSettings } from "../app/config.ts";
import { renderEstimationPrompt } from "../app/prompts/loader.ts";
import { createProvider } from "../app/services/providers.ts";
import { estimationRequest } from "./fake-provider.ts";

const RESPONSES: Record<string, unknown> = {
  "/v1/chat/completions": {
    id: "1",
    object: "chat.completion",
    created: 0,
    model: "fake",
    choices: [{ index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" }],
    usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
  },
  "/v1/messages": {
    id: "1",
    type: "message",
    role: "assistant",
    model: "fake",
    content: [{ type: "text", text: "ok" }],
    stop_reason: "end_turn",
    usage: { input_tokens: 1, output_tokens: 1 },
  },
};

const bodies: Record<string, { system?: unknown; messages: unknown }> = {};
const server = createServer(async (req, res) => {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  bodies[req.url ?? ""] = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  res.setHeader("Content-Type", "application/json").end(JSON.stringify(RESPONSES[req.url ?? ""]));
});
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
after(() => server.close());
const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

const { system, user } = renderEstimationPrompt(estimationRequest("Una web con formulario de contacto y blog"));

test("OpenAI recibe el system y el user como dos mensajes separados", async () => {
  const provider = createProvider(parseSettings({ OPENAI_API_KEY: "fake", OPENAI_BASE_URL: `${baseUrl}/v1` }));
  await provider.complete({ systemPrompt: system, userPrompt: user });
  assert.deepEqual(bodies["/v1/chat/completions"]?.messages, [
    { role: "system", content: system },
    { role: "user", content: user },
  ]);
});

test("Anthropic recibe el system en su campo y el user como único mensaje", async () => {
  const provider = createProvider(parseSettings({ LLM_PROVIDER: "anthropic", ANTHROPIC_API_KEY: "fake", ANTHROPIC_BASE_URL: baseUrl }));
  await provider.complete({ systemPrompt: system, userPrompt: user });
  assert.equal(bodies["/v1/messages"]?.system, system);
  assert.deepEqual(bodies["/v1/messages"]?.messages, [{ role: "user", content: user }]);
});
