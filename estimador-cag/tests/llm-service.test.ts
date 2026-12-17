import assert from "node:assert/strict";
import { test } from "node:test";

import { parseSettings } from "../app/config.ts";
import { renderEstimationPrompt } from "../app/prompts/loader.ts";
import type { EstimationRequest } from "../app/schemas.ts";
import { createEstimator, type Estimation, type EstimationStreamItem, type Estimator } from "../app/services/llm-service.ts";
import { StructuredOutputError } from "../app/services/structured.ts";
import { estimationRequest, FAILING_DESCRIPTION, FAKE_RESULT, FakeProvider, INVALID_OUTPUT_DESCRIPTION, ScriptedProvider } from "./fake-provider.ts";

const A = estimationRequest("Proyecto A: una web con formulario de contacto");
const B = estimationRequest("Proyecto B: una app para reservar pistas de pádel");
const BOOM = estimationRequest(FAILING_DESCRIPTION);
const INVALID = estimationRequest(INVALID_OUTPUT_DESCRIPTION);

async function collect(estimator: Estimator, request: EstimationRequest): Promise<{ items: EstimationStreamItem[]; estimation: Estimation }> {
  const items: EstimationStreamItem[] = [];
  for await (const item of estimator.streamEstimation(request)) items.push(item);
  const last = items.at(-1);
  assert.ok(last?.kind === "done", "el stream debe terminar con la Estimation");
  assert.equal(items.filter(({ kind }) => kind === "done").length, 1, "un solo done, el último");
  return { items, estimation: last.estimation };
}

test("caché exact-match (normal y streaming): guarda el resultado validado", async () => {
  const settings = parseSettings({ OPENAI_API_KEY: "fake-key-for-checks" });
  const provider = new FakeProvider();
  const estimator = createEstimator({ settings, provider });
  const calls = () => provider.calls; // función: assert.equal estrecharía provider.calls a un literal

  const first = await estimator.generateEstimation(A);
  const second = await estimator.generateEstimation(A);
  assert.equal(calls(), 1, "la segunda llamada idéntica no debe llegar al proveedor");
  assert.deepEqual([first.cached, second.cached], [null, "exact"]);
  assert.deepEqual(first.result, FAKE_RESULT);
  assert.deepEqual(second.result, first.result);

  let { estimation } = await collect(estimator, A);
  assert.ok(calls() === 1 && estimation.cached === "exact", "el streaming reutiliza lo que cacheó la llamada normal");

  ({ estimation } = await collect(estimator, B));
  assert.ok(calls() === 2 && estimation.cached === null);
  assert.equal((await estimator.generateEstimation(B)).cached, "exact", "la llamada normal reutiliza lo que cacheó el streaming");

  settings.primary.model = "otro-modelo";
  assert.equal((await estimator.generateEstimation(A)).cached, null, "cambiar de modelo es otra clave");
  assert.equal(calls(), 3);
});

test("un fallo del proveedor se propaga y no se cachea", async () => {
  const provider = new FakeProvider();
  const estimator = createEstimator({ settings: parseSettings({ OPENAI_API_KEY: "fake" }), provider });
  const calls = () => provider.calls;

  await assert.rejects(estimator.generateEstimation(BOOM), /boom/);
  await assert.rejects(collect(estimator, BOOM), /boom/);
  assert.equal(calls(), 2, "el segundo intento vuelve a llamar al proveedor");
});

test("una respuesta que nunca valida agota STRUCTURED_MAX_ATTEMPTS, lanza StructuredOutputError y no se cachea", async () => {
  const provider = new FakeProvider();
  const estimator = createEstimator({ settings: parseSettings({ OPENAI_API_KEY: "fake", STRUCTURED_MAX_ATTEMPTS: "2" }), provider });
  const calls = () => provider.calls;

  await assert.rejects(estimator.generateEstimation(INVALID), StructuredOutputError);
  assert.equal(calls(), 2);
  await assert.rejects(estimator.generateEstimation(INVALID), StructuredOutputError);
  assert.equal(calls(), 4, "lo que no validó no está en la caché");
});

test("el stream emite los parciales de cada intento, el reintento entre ellos y el resultado al final", async () => {
  const bad = { ...FAKE_RESULT, total_hours: 1 };
  const provider = new ScriptedProvider([JSON.stringify(bad), JSON.stringify(FAKE_RESULT)]);
  const { items, estimation } = await collect(createEstimator({ settings: parseSettings({ OPENAI_API_KEY: "fake" }), provider }), A);
  assert.deepEqual(
    items.map(({ kind }) => kind),
    ["partial", "retry", "partial", "done"],
  );
  assert.deepEqual(items[0], { kind: "partial", value: bad });
  assert.deepEqual(estimation.result, FAKE_RESULT);
});

test("un hit de caché no emite parciales: solo el done", async () => {
  const estimator = createEstimator({ settings: parseSettings({ OPENAI_API_KEY: "fake" }), provider: new FakeProvider() });
  await estimator.generateEstimation(A);
  const { items } = await collect(estimator, A);
  assert.deepEqual(
    items.map(({ kind }) => kind),
    ["done"],
  );
});

test("cada intento deja un llm_call con su número, si validó, sus tokens y su coste", async (t) => {
  const lines: string[] = [];
  const provider = new ScriptedProvider([JSON.stringify({ ...FAKE_RESULT, total_hours: 1 }), JSON.stringify(FAKE_RESULT)]);
  const estimator = createEstimator({ settings: parseSettings({ OPENAI_API_KEY: "fake" }), provider });
  t.mock.method(process.stdout, "write", (line: string) => lines.push(line) > 0);
  await estimator.generateEstimation(A);
  t.mock.restoreAll();

  const calls = lines.map((line) => JSON.parse(line)).filter(({ event }) => event === "llm_call");
  assert.deepEqual(
    calls.map(({ attempt, valid, cost_usd, cache_hit }) => ({ attempt, valid, cost_usd, cache_hit })),
    [
      { attempt: 1, valid: false, cost_usd: 0.001, cache_hit: false },
      { attempt: 2, valid: true, cost_usd: 0.001, cache_hit: false },
    ],
  );
});

test("el proveedor recibe el prompt renderizado con PROMPT_VERSION y la versión llega al resultado", async () => {
  const provider = new FakeProvider();
  const settings = parseSettings({ OPENAI_API_KEY: "fake", PROMPT_VERSION: "v1" });
  const estimation = await createEstimator({ settings, provider }).generateEstimation(A);
  const { system, user } = renderEstimationPrompt(A, "v1");
  assert.deepEqual(provider.lastPrompt, { system, messages: [{ role: "user", content: user }] });
  assert.equal(estimation.promptVersion, "v1");
  assert.equal((await collect(createEstimator({ settings, provider }), A)).estimation.promptVersion, "v1");
});

test("cada campo del formulario forma parte de la clave de caché", async () => {
  const provider = new FakeProvider();
  const estimator = createEstimator({ settings: parseSettings({ OPENAI_API_KEY: "fake" }), provider });
  const calls = () => provider.calls;

  await estimator.generateEstimation(A);

  const variants = [{ project_type: "mobile_app" }, { detail_level: "detailed" }, { output_format: "narrative" }] as const;
  for (const [index, change] of variants.entries()) {
    assert.equal((await estimator.generateEstimation({ ...A, ...change })).cached, null, JSON.stringify(change));
    assert.equal(calls(), index + 2);
  }
});

test("una PROMPT_VERSION sin carpeta falla al arrancar, no en cada petición", () => {
  assert.throws(
    () => createEstimator({ settings: parseSettings({ OPENAI_API_KEY: "fake", PROMPT_VERSION: "v999" }), provider: new FakeProvider() }),
    /PROMPT_VERSION=v999 no existe/,
  );
});
