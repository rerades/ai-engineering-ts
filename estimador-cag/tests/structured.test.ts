/**
 * streamStructured: pide al proveedor el JSON del esquema, lo valida y, si no pasa, se lo devuelve al
 * modelo con el error para que lo corrija. Es lo que hace Instructor con max_retries en la versión Python.
 */

import assert from "node:assert/strict";
import { test } from "node:test";

import { EstimationResult } from "../app/schemas.ts";
import { type StructuredEvent, StructuredOutputError, streamStructured } from "../app/services/structured.ts";
import type { Provider } from "../app/services/providers.ts";
import { FAKE_RESULT, FAKE_TEXT_PARTS, FakeProvider, ScriptedProvider } from "./fake-provider.ts";

const PROMPT = { system: "Eres un estimador.", messages: [{ role: "user" as const, content: "Estima una web con blog." }] };
const VALID = JSON.stringify(FAKE_RESULT);
const BAD_SUM = JSON.stringify({ ...FAKE_RESULT, total_hours: 90 });

type Event = StructuredEvent<EstimationResult>;

async function collectAll(events: AsyncGenerator<Event>): Promise<Event[]> {
  const collected: Event[] = [];
  for await (const event of events) collected.push(event);
  return collected;
}

/** Sin los partial, que tienen su propio test: retry y result. */
async function collect(events: AsyncGenerator<Event>): Promise<Exclude<Event, { kind: "partial" }>[]> {
  return (await collectAll(events)).filter((event) => event.kind !== "partial");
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
    for await (const event of streamStructured(provider, PROMPT, EstimationResult, 3)) if (event.kind !== "partial") events.push(event.kind);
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

test("cada trozo emite un partial con el objeto parcial del texto acumulado del intento", async () => {
  const events = await collectAll(streamStructured(new FakeProvider(), PROMPT, EstimationResult, 6));
  assert.deepEqual(
    events.map(({ kind }) => kind),
    ["partial", "partial", "result"],
  );
  const [first, second] = events;
  assert.ok(first?.kind === "partial" && second?.kind === "partial");
  assert.deepEqual(first.value, JSON.parse(`${FAKE_TEXT_PARTS[0]}"}`), "el string a medias llega cortado");
  assert.deepEqual(second.value, FAKE_RESULT);
});

test("un texto que aún no se puede parsear no emite partial, y tras un retry los partial son del intento nuevo", async () => {
  const provider = new ScriptedProvider(["no es json", JSON.stringify(FAKE_RESULT)]);
  const events = await collectAll(streamStructured(provider, PROMPT, EstimationResult, 6));
  assert.deepEqual(
    events.map(({ kind }) => kind),
    ["retry", "partial", "result"],
  );
});

test("un trozo que no cambia el objeto (un número a medias) no emite otro partial", async () => {
  // El tercer trozo cierra el número 80: el segundo ("8" sin cerrar) no añade nada que partialParse dé.
  const chunks = ['{"summary":"Web corporativa con blog"', ',"confidence_pct":8', "0}"];
  const provider: Provider = {
    label: "trozos",
    async *stream() {
      for (const text of chunks) yield { kind: "text", text };
      yield { kind: "done", completion: { text: chunks.join(""), provider: "openai", model: "m", inputTokens: 1, outputTokens: 1, costUsd: 0, cached: false } };
    },
  };
  const partials: unknown[] = [];
  await (async () => {
    for await (const event of streamStructured(provider, PROMPT, EstimationResult, 1)) if (event.kind === "partial") partials.push(event.value);
  })().catch(() => {}); // el objeto final no cumple el esquema: aquí solo cuentan los partial
  assert.deepEqual(partials, [{ summary: "Web corporativa con blog" }, { summary: "Web corporativa con blog", confidence_pct: 80 }]);
});
