import assert from "node:assert/strict";
import { test } from "node:test";

import { parseSettings } from "../app/config.ts";
import { createEstimator, type Estimator } from "../app/services/llm-service.ts";
import type { Completion } from "../app/services/providers.ts";
import { FAKE_TEXT_PARTS, FakeProvider } from "./fake-provider.ts";

async function collect(estimator: Estimator, transcript: string): Promise<{ texts: string[]; completion: Completion }> {
  const texts: string[] = [];
  let completion: Completion | undefined;
  for await (const item of estimator.streamEstimation(transcript)) {
    assert.equal(completion, undefined, "el Completion debe ser el último elemento del stream");
    if (item.kind === "done") completion = item.completion;
    else texts.push(item.text);
  }
  assert.ok(completion, "el stream debe terminar con el Completion");
  return { texts, completion };
}

test("caché exact-match (normal y streaming)", async () => {
  const settings = parseSettings({ OPENAI_API_KEY: "fake-key-for-checks" });
  const provider = new FakeProvider();
  const estimator = createEstimator({ settings, provider });
  const calls = () => provider.calls; // función: assert.equal estrecharía provider.calls a un literal

  const first = await estimator.generateEstimation("transcripción A");
  const second = await estimator.generateEstimation("transcripción A");
  assert.equal(calls(), 1, "la segunda llamada idéntica no debe llegar al proveedor");
  assert.deepEqual([first.cached, second.cached], [false, true]);
  assert.equal(second.text, first.text);
  assert.equal(second.costUsd, 0, "un hit de caché no cuesta nada");

  let { texts, completion } = await collect(estimator, "transcripción A");
  assert.ok(calls() === 1 && completion.cached, "el streaming reutiliza lo que cacheó la llamada normal");
  assert.equal(texts.join(""), first.text);

  ({ texts, completion } = await collect(estimator, "transcripción B"));
  assert.ok(calls() === 2 && !completion.cached);
  assert.deepEqual(texts, FAKE_TEXT_PARTS, "en un miss el texto llega a trozos");
  assert.ok((await estimator.generateEstimation("transcripción B")).cached, "la llamada normal reutiliza lo que cacheó el streaming");

  settings.llmModel = "otro-modelo";
  assert.ok(!(await estimator.generateEstimation("transcripción A")).cached, "cambiar de modelo es otra clave");
  assert.equal(calls(), 3);
});

test("un fallo del proveedor se propaga y no se cachea", async () => {
  const provider = new FakeProvider();
  const estimator = createEstimator({ settings: parseSettings({ OPENAI_API_KEY: "fake" }), provider });
  const calls = () => provider.calls;

  await assert.rejects(estimator.generateEstimation("boom"), /boom/);
  await assert.rejects(collect(estimator, "boom"), /boom/);
  assert.equal(calls(), 2, "el segundo intento vuelve a llamar al proveedor");
});
