import assert from "node:assert/strict";
import { test } from "node:test";

import { parseSettings } from "../app/config.ts";

test("exige la clave del proveedor elegido", () => {
  assert.throws(() => parseSettings({ LLM_PROVIDER: "anthropic", OPENAI_API_KEY: "sk" }), /Falta ANTHROPIC_API_KEY para LLM_PROVIDER=anthropic/);
  assert.throws(() => parseSettings({ OPENAI_API_KEY: "" }), /Falta OPENAI_API_KEY/);
});

const pick = ({ criticModel, bossMaxIterations }: ReturnType<typeof parseSettings>) => ({ criticModel, bossMaxIterations });

test("usa la clave y la URL del proveedor elegido; una URL vacía es la de por defecto del SDK", () => {
  const settings = parseSettings({ LLM_PROVIDER: "anthropic", ANTHROPIC_API_KEY: "sk-ant", ANTHROPIC_BASE_URL: "", PORT: "8001" });
  assert.deepEqual(settings, {
    primary: { provider: "anthropic", model: "gpt-4o-mini", apiKey: "sk-ant", baseUrl: undefined },
    fallback: undefined,
    llmRetries: 1,
    llmTimeoutMs: 30_000,
    structuredMaxAttempts: 6,
    moderationApiKey: undefined,
    guardrailsLogOnly: false,
    redisUrl: undefined,
    cacheTtlSeconds: 86_400,
    embeddings: undefined,
    semanticCache: { threshold: 0.92, ttlSeconds: 86_400, logOnly: false },
    appEnv: "development",
    promptVersion: "v3",
    port: 8001,
    sessionMaxTurns: 6,
    maxAttachmentChars: 20_000,
    maxUploadBytes: 10 * 1024 * 1024,
    memoryAblation: "none",
    criticModel: "gpt-4o-mini",
    bossMaxIterations: 3,
  });
});

test("CRITIC_MODEL vacío es LLM_MODEL; BOSS_MAX_ITERATIONS vacío es 3 y tiene que ser al menos 1", () => {
  const env = { OPENAI_API_KEY: "sk", LLM_MODEL: "openai/gpt-4o-mini" };
  assert.deepEqual(pick(parseSettings({ ...env, CRITIC_MODEL: "", BOSS_MAX_ITERATIONS: "" })), { criticModel: "openai/gpt-4o-mini", bossMaxIterations: 3 });
  assert.deepEqual(pick(parseSettings({ ...env, CRITIC_MODEL: "openai/gpt-4.1-mini", BOSS_MAX_ITERATIONS: "2" })), {
    criticModel: "openai/gpt-4.1-mini",
    bossMaxIterations: 2,
  });
  assert.throws(() => parseSettings({ ...env, BOSS_MAX_ITERATIONS: "0" }));
});

test("OPENAI_MODERATION_API_KEY es opcional: vacía es no moderar", () => {
  assert.equal(parseSettings({ OPENAI_API_KEY: "sk", OPENAI_MODERATION_API_KEY: "" }).moderationApiKey, undefined);
  assert.equal(parseSettings({ OPENAI_API_KEY: "sk", OPENAI_MODERATION_API_KEY: "sk-mod" }).moderationApiKey, "sk-mod");
});

test("GUARDRAILS_LOG_ONLY acepta true/false; vacío es false", () => {
  assert.equal(parseSettings({ OPENAI_API_KEY: "sk", GUARDRAILS_LOG_ONLY: "" }).guardrailsLogOnly, false);
  assert.equal(parseSettings({ OPENAI_API_KEY: "sk", GUARDRAILS_LOG_ONLY: "true" }).guardrailsLogOnly, true);
  assert.throws(() => parseSettings({ OPENAI_API_KEY: "sk", GUARDRAILS_LOG_ONLY: "quizá" }));
});

test("PROMPT_VERSION tiene que ser una carpeta vN", () => {
  assert.equal(parseSettings({ OPENAI_API_KEY: "sk", PROMPT_VERSION: "v2" }).promptVersion, "v2");
  assert.throws(() => parseSettings({ OPENAI_API_KEY: "sk", PROMPT_VERSION: "../../etc" }), /PROMPT_VERSION debe ser/);
});

test("el respaldo usa la clave y la URL de su proveedor, y su propio modelo", () => {
  const settings = parseSettings({
    OPENAI_API_KEY: "sk-or",
    FALLBACK_PROVIDER: "anthropic",
    FALLBACK_MODEL: "claude-haiku-5-5",
    ANTHROPIC_API_KEY: "sk-or",
    ANTHROPIC_BASE_URL: "https://openrouter.ai/api",
  });
  assert.deepEqual(settings.fallback, {
    provider: "anthropic",
    model: "claude-haiku-5-5",
    apiKey: "sk-or",
    baseUrl: "https://openrouter.ai/api",
  });
});

test("sin FALLBACK_PROVIDER no hay respaldo; con él, faltan el modelo o la clave es un error", () => {
  assert.equal(parseSettings({ OPENAI_API_KEY: "sk", FALLBACK_PROVIDER: "" }).fallback, undefined);
  assert.throws(() => parseSettings({ OPENAI_API_KEY: "sk", FALLBACK_PROVIDER: "anthropic", ANTHROPIC_API_KEY: "sk" }), /Falta FALLBACK_MODEL/);
  assert.throws(
    () => parseSettings({ OPENAI_API_KEY: "sk", FALLBACK_PROVIDER: "anthropic", FALLBACK_MODEL: "claude-haiku-5-5" }),
    /Falta ANTHROPIC_API_KEY para FALLBACK_PROVIDER=anthropic/,
  );
});

test("LLM_RETRIES es un entero ≥ 0 y LLM_TIMEOUT van en segundos", () => {
  const settings = parseSettings({ OPENAI_API_KEY: "sk", LLM_RETRIES: "0", LLM_TIMEOUT: "2.5" });
  assert.deepEqual([settings.llmRetries, settings.llmTimeoutMs], [0, 2500]);
  assert.throws(() => parseSettings({ OPENAI_API_KEY: "sk", LLM_RETRIES: "-1" }));
  assert.throws(() => parseSettings({ OPENAI_API_KEY: "sk", LLM_TIMEOUT: "0" }));
});

test("STRUCTURED_MAX_ATTEMPTS es un entero ≥ 1: un intento es no reintentar", () => {
  assert.equal(parseSettings({ OPENAI_API_KEY: "sk", STRUCTURED_MAX_ATTEMPTS: "1" }).structuredMaxAttempts, 1);
  assert.throws(() => parseSettings({ OPENAI_API_KEY: "sk", STRUCTURED_MAX_ATTEMPTS: "0" }));
});

test("la caché semántica usa OPENAI_API_KEY y OPENAI_BASE_URL; sin esa clave no hay embeddings", () => {
  assert.deepEqual(parseSettings({ OPENAI_API_KEY: "sk-or" }).embeddings, {
    model: "openai/text-embedding-3-small",
    apiKey: "sk-or",
    baseUrl: "https://openrouter.ai/api/v1",
  });
  assert.equal(parseSettings({ LLM_PROVIDER: "anthropic", ANTHROPIC_API_KEY: "sk-ant" }).embeddings, undefined);
});

test("variables de caché vacías toman el defecto: un umbral vacío no es 0 (serviría cualquier cosa)", () => {
  const empty = parseSettings({
    OPENAI_API_KEY: "sk",
    REDIS_URL: "",
    CACHE_TTL: "",
    SEMANTIC_CACHE_TTL: "",
    SEMANTIC_CACHE_THRESHOLD: "",
    SEMANTIC_CACHE_LOG_ONLY: "",
  });
  assert.deepEqual([empty.redisUrl, empty.cacheTtlSeconds, empty.semanticCache], [undefined, 86_400, { threshold: 0.92, ttlSeconds: 86_400, logOnly: false }]);

  const set = parseSettings({
    OPENAI_API_KEY: "sk",
    REDIS_URL: "redis://localhost:6379",
    CACHE_TTL: "60",
    SEMANTIC_CACHE_THRESHOLD: "0.9",
    SEMANTIC_CACHE_LOG_ONLY: "true",
  });
  assert.deepEqual(
    [set.redisUrl, set.cacheTtlSeconds, set.semanticCache],
    ["redis://localhost:6379", 60, { threshold: 0.9, ttlSeconds: 86_400, logOnly: true }],
  );

  for (const SEMANTIC_CACHE_THRESHOLD of ["1.5", "-0.1", "alto"]) {
    assert.throws(() => parseSettings({ OPENAI_API_KEY: "sk", SEMANTIC_CACHE_THRESHOLD }), /SEMANTIC_CACHE_THRESHOLD/, SEMANTIC_CACHE_THRESHOLD);
  }
  assert.throws(() => parseSettings({ OPENAI_API_KEY: "sk", CACHE_TTL: "0" }));
});
