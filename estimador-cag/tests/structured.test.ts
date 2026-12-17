/**
 * streamStructured: pide al proveedor el JSON del esquema, lo valida y, si no pasa, se lo devuelve al
 * modelo con el error para que lo corrija. Es lo que hace Instructor con max_retries en la versión Python.
 */

import assert from "node:assert/strict";
import { test } from "node:test";

import { EstimationResult } from "../app/schemas.ts";
import { type StructuredEvent, StructuredOutputError, streamStructured } from "../app/services/structured.ts";
import { FAKE_RESULT, FakeProvider, ScriptedProvider } from "./fake-provider.ts";

const PROMPT = { system: "Eres un estimador.", messages: [{ role: "user" as const, content: "Estima una web con blog." }] };
const VALID = JSON.stringify(FAKE_RESULT);
const BAD_SUM = JSON.stringify({ ...FAKE_RESULT, total_hours: 90 });

async function collect(events: AsyncGenerator<StructuredEvent<EstimationResult>>): Promise<StructuredEvent<EstimationResult>[]> {
  const collected: StructuredEvent<EstimationResult>[] = [];
  for await (const event of events) collected.push(event);
  return collected;
}

test("una respuesta válida al primer intento termina en result, sin reintentos", async () => {
  const provider = new ScriptedProvider([VALID]);
  const events = await collect(streamStructured(provider, PROMPT, EstimationResult, 6));
  assert.deepEqual(
    events.map(({ kind }) => kind),
    ["result"],
  );
  const [result] = events;
  assert.ok(result?.kind === "result");
  assert.deepEqual(result.value, FAKE_RESULT);
  assert.equal(result.attempts, 1);
});

test("si no pasa la validación, el siguiente intento recibe su respuesta y el error, y emite retry", async () => {
  const provider = new ScriptedProvider([BAD_SUM, VALID]);
  const events = await collect(streamStructured(provider, PROMPT, EstimationResult, 6));

  const [retry, result] = events;
  assert.ok(retry?.kind === "retry");
  assert.deepEqual([retry.attempt, retry.maxAttempts], [1, 6]);
  assert.match(retry.errors.join("\n"), /total_hours/);
  assert.ok(result?.kind === "result" && result.attempts === 2);

  const second = provider.prompts[1];
  assert.equal(second?.system, PROMPT.system, "el system no cambia");
  assert.deepEqual(second?.messages.slice(0, 2), [...PROMPT.messages, { role: "assistant", content: BAD_SUM }]);
  const correction = second?.messages[2];
  assert.equal(correction?.role, "user");
  assert.match(correction?.content ?? "", /total_hours/, "el modelo ve qué tiene que corregir");
});

test("un texto que no es JSON también se reintenta, con el error de parseo", async () => {
  const provider = new ScriptedProvider(["no es json", VALID]);
  const [retry] = await collect(streamStructured(provider, PROMPT, EstimationResult, 6));
  assert.ok(retry?.kind === "retry");
  assert.match(retry.errors.join("\n"), /JSON/);
});

test("al agotar los intentos lanza StructuredOutputError con el último error, tras maxAttempts llamadas", async () => {
  const provider = new ScriptedProvider(Array(3).fill(BAD_SUM));
  const events: string[] = [];
  const error = await (async () => {
    for await (const event of streamStructured(provider, PROMPT, EstimationResult, 3)) events.push(event.kind);
  })().catch((caught: unknown) => caught);
  assert.ok(error instanceof StructuredOutputError);
  assert.match(error.message, /3 intentos.*total_hours/s);
  assert.equal(provider.prompts.length, 3);
  assert.deepEqual(events, ["retry", "retry"], "el último intento fallido no anuncia un reintento que no va a haber");
});

test("el proveedor recibe el esquema que tiene que cumplir la respuesta", async () => {
  const provider = new FakeProvider();
  await collect(streamStructured(provider, PROMPT, EstimationResult, 6));
  assert.equal(provider.lastFormat, EstimationResult);
});

test("cada intento lleva el Completion de su llamada, para registrar tokens y coste de todos", async () => {
  const events = await collect(streamStructured(new ScriptedProvider([BAD_SUM, VALID]), PROMPT, EstimationResult, 6));
  assert.deepEqual(
    events.map((event) => event.completion.text),
    [BAD_SUM, VALID],
  );
});
