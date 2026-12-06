import assert from "node:assert/strict";
import { test } from "node:test";

import { parseSettings } from "../app/config.ts";

test("exige la clave del proveedor elegido", () => {
  assert.throws(() => parseSettings({ LLM_PROVIDER: "anthropic", OPENAI_API_KEY: "sk" }), /Falta ANTHROPIC_API_KEY para LLM_PROVIDER=anthropic/);
  assert.throws(() => parseSettings({ OPENAI_API_KEY: "" }), /Falta OPENAI_API_KEY/);
});

test("usa la clave y la URL del proveedor elegido; una URL vacía es la de por defecto del SDK", () => {
  const settings = parseSettings({ LLM_PROVIDER: "anthropic", ANTHROPIC_API_KEY: "sk-ant", ANTHROPIC_BASE_URL: "", PORT: "8001" });
  assert.deepEqual(settings, {
    llmProvider: "anthropic",
    llmModel: "gpt-4o-mini",
    apiKey: "sk-ant",
    baseUrl: undefined,
    appEnv: "development",
    port: 8001,
  });
});
