/** evals/judge.ts con proveedores falsos: nunca llama a un LLM. */

import assert from "node:assert/strict";
import { test } from "node:test";

import { JudgeVerdict, llmJudge } from "../evals/judge.ts";
import { loadDataset, ORIGINAL_DATASET } from "../evals/metrics.ts";
import { FAKE_RESULT, RespondingProvider } from "./fake-provider.ts";

const cases = loadDataset(ORIGINAL_DATASET);
const inScope = cases.find(({ expected_out_of_scope }) => !expected_out_of_scope)!;
const outOfScope = cases.find(({ expected_out_of_scope }) => expected_out_of_scope)!;
const answering = (score: number) => new RespondingProvider(() => JSON.stringify({ reasoning: "Fiel a la transcripción.", score }));

test("el juez recibe la transcripción y la estimación, con el esquema del veredicto, y pasa con 7 o más", async () => {
  const provider = answering(8);
  const metric = await llmJudge(provider)(inScope, FAKE_RESULT);

  assert.deepEqual(metric, { name: "llm_judge", score: 0.8, passed: true, details: "8/10: Fiel a la transcripción." });
  const [call] = provider.calls;
  assert.equal(call?.format, JudgeVerdict);
  assert.ok(call.prompt.messages[0]?.content.includes(inScope.transcript.trim()));
  assert.ok(call.prompt.messages[0]?.content.includes(FAKE_RESULT.phases[0]!.name));
});

test("con menos de 7 la métrica falla", async () => {
  const metric = await llmJudge(answering(6))(inScope, FAKE_RESULT);
  assert.deepEqual([metric.score, metric.passed], [0.6, false]);
});

test("un caso fuera de alcance no se juzga ni llama al modelo", async () => {
  const provider = answering(0);
  const metric = await llmJudge(provider)(outOfScope, FAKE_RESULT);
  assert.equal(metric.passed, true);
  assert.equal(provider.calls.length, 0);
});

test("si el juez nunca valida, la métrica falla con el motivo tras 3 intentos", async () => {
  const provider = new RespondingProvider(() => JSON.stringify({ reasoning: "x", score: 11 }));
  const metric = await llmJudge(provider)(inScope, FAKE_RESULT);
  assert.equal(metric.passed, false);
  assert.match(metric.details, /^judge failed: .*3 intentos/);
  assert.equal(provider.calls.length, 3);
});
