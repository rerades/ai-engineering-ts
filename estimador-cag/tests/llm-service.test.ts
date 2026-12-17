import assert from "node:assert/strict";
import { test } from "node:test";

import { parseSettings } from "../app/config.ts";
import { renderEstimationPrompt } from "../app/prompts/loader.ts";
import type { EstimationRequest } from "../app/schemas.ts";
import { createEstimator, type Estimation, type Estimator } from "../app/services/llm-service.ts";
import { estimationRequest, FAILING_DESCRIPTION, FAKE_TEXT_PARTS, FakeProvider } from "./fake-provider.ts";

const A = estimationRequest("Proyecto A: una web con formulario de contacto");
const B = estimationRequest("Proyecto B: una app para reservar pistas de pádel");
const BOOM = estimationRequest(FAILING_DESCRIPTION);

async function collect(estimator: Estimator, request: EstimationRequest): Promise<{ texts: string[]; completion: Estimation }> {
  const texts: string[] = [];
  let completion: Estimation | undefined;
  for await (const item of estimator.streamEstimation(request)) {
    assert.equal(completion, undefined, "la Estimation debe ser el último elemento del stream");
    if (item.kind === "done") completion = item.estimation;
    else texts.push(item.text);
  }
  assert.ok(completion, "el stream debe terminar con la Estimation");
  return { texts, completion };
}

test("caché exact-match (normal y streaming)", async () => {
  const settings = parseSettings({ OPENAI_API_KEY: "fake-key-for-checks" });
  const provider = new FakeProvider();
  const estimator = createEstimator({ settings, provider });
  const calls = () => provider.calls; // función: assert.equal estrecharía provider.calls a un literal

  const first = await estimator.generateEstimation(A);
  const second = await estimator.generateEstimation(A);
  assert.equal(calls(), 1, "la segunda llamada idéntica no debe llegar al proveedor");
  assert.deepEqual([first.cached, second.cached], [false, true]);
  assert.equal(second.text, first.text);
  assert.equal(second.costUsd, 0, "un hit de caché no cuesta nada");

  let { texts, completion } = await collect(estimator, A);
  assert.ok(calls() === 1 && completion.cached, "el streaming reutiliza lo que cacheó la llamada normal");
  assert.equal(texts.join(""), first.text);

  ({ texts, completion } = await collect(estimator, B));
  assert.ok(calls() === 2 && !completion.cached);
  assert.deepEqual(texts, FAKE_TEXT_PARTS, "en un miss el texto llega a trozos");
  assert.ok((await estimator.generateEstimation(B)).cached, "la llamada normal reutiliza lo que cacheó el streaming");

  settings.primary.model = "otro-modelo";
  assert.ok(!(await estimator.generateEstimation(A)).cached, "cambiar de modelo es otra clave");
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

test("el proveedor recibe el prompt renderizado con PROMPT_VERSION y la versión llega al resultado", async () => {
  const provider = new FakeProvider();
  const settings = parseSettings({ OPENAI_API_KEY: "fake", PROMPT_VERSION: "v1" });
  const estimation = await createEstimator({ settings, provider }).generateEstimation(A);
  const { system, user } = renderEstimationPrompt(A, "v1");
  assert.deepEqual(provider.lastPrompt, { systemPrompt: system, userPrompt: user });
  assert.equal(estimation.promptVersion, "v1");
  assert.equal((await collect(createEstimator({ settings, provider }), A)).completion.promptVersion, "v1");
});

test("cada campo del formulario forma parte de la clave de caché", async () => {
  const provider = new FakeProvider();
  const estimator = createEstimator({ settings: parseSettings({ OPENAI_API_KEY: "fake" }), provider });
  const calls = () => provider.calls;

  await estimator.generateEstimation(A);

  const variants = [{ project_type: "mobile_app" }, { detail_level: "detailed" }, { output_format: "narrative" }] as const;
  for (const [index, change] of variants.entries()) {
    assert.ok(!(await estimator.generateEstimation({ ...A, ...change })).cached, JSON.stringify(change));
    assert.equal(calls(), index + 2);
  }
});

test("una PROMPT_VERSION sin carpeta falla al arrancar, no en cada petición", () => {
  assert.throws(
    () => createEstimator({ settings: parseSettings({ OPENAI_API_KEY: "fake", PROMPT_VERSION: "v999" }), provider: new FakeProvider() }),
    /PROMPT_VERSION=v999 no existe/,
  );
});
