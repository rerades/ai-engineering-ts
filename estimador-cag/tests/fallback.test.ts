import assert from "node:assert/strict";
import { test } from "node:test";

import { renderEstimationPrompt } from "../app/prompts/loader.ts";
import { EstimationResult } from "../app/schemas.ts";
import { ProvidersUnavailableError, type StreamItem, withFallback } from "../app/services/providers.ts";
import { estimationRequest, FAILING_DESCRIPTION, FAKE_TEXT_PARTS, FakeProvider, MIDSTREAM_FAILING_DESCRIPTION } from "./fake-provider.ts";

const prompt = (description: string) => {
  const { system, user } = renderEstimationPrompt(estimationRequest(description));
  return { system, messages: [{ role: "user" as const, content: user }] };
};

async function drain(stream: AsyncGenerator<StreamItem>): Promise<StreamItem[]> {
  const items: StreamItem[] = [];
  for await (const item of stream) items.push(item);
  return items;
}

/** Falla siempre antes del primer trozo, sea cual sea el prompt. */
class DownProvider extends FakeProvider {
  // oxlint-disable-next-line require-yield -- tiene que ser generador para sustituir a stream(), pero falla antes de dar nada
  override async *stream(): AsyncGenerator<StreamItem> {
    this.calls += 1;
    throw new Error(`${this.label} caído`);
  }
}

test("si el primario falla antes del primer trozo, responde el respaldo", async () => {
  const primary = new DownProvider("primario");
  const fallback = new FakeProvider("respaldo");
  const items = await drain(withFallback(primary, fallback).stream(prompt("Una web con formulario de contacto"), EstimationResult));
  assert.deepEqual([primary.calls, fallback.calls], [1, 1]);
  assert.deepEqual(
    items.flatMap((item) => (item.kind === "text" ? [item.text] : [])),
    FAKE_TEXT_PARTS,
  );
  assert.equal(items.at(-1)?.kind, "done");
});

test("si el primario responde, el respaldo no se llama", async () => {
  const fallback = new FakeProvider("respaldo");
  await drain(withFallback(new FakeProvider("primario"), fallback).stream(prompt("Una web con formulario de contacto"), EstimationResult));
  assert.equal(fallback.calls, 0);
});

test("si fallan todos antes del primer trozo, ProvidersUnavailableError con el error de cada uno", async () => {
  const error = await drain(withFallback(new DownProvider("primario"), new DownProvider("respaldo")).stream(prompt("x".repeat(20)), EstimationResult)).catch(
    (caught: unknown) => caught,
  );
  assert.ok(error instanceof ProvidersUnavailableError);
  assert.match(error.message, /primario caído.*respaldo caído/);
});

test("sin respaldo, un fallo antes del primer trozo también es ProvidersUnavailableError", async () => {
  await assert.rejects(drain(withFallback(new FakeProvider()).stream(prompt(FAILING_DESCRIPTION), EstimationResult)), ProvidersUnavailableError);
});

test("un corte a mitad de stream se propaga tal cual y no cambia de proveedor", async () => {
  const fallback = new FakeProvider("respaldo");
  const stream = withFallback(new FakeProvider("primario"), fallback).stream(prompt(MIDSTREAM_FAILING_DESCRIPTION), EstimationResult);
  const error = await drain(stream).catch((caught: unknown) => caught);
  assert.ok(error instanceof Error && !(error instanceof ProvidersUnavailableError));
  assert.equal(error.message, "corte");
  assert.equal(fallback.calls, 0, "ya se emitieron trozos del primario: cambiar mezclaría dos respuestas");
});

test("cerrar el stream a medias cierra también el del proveedor", async () => {
  let closed = false;
  const primary = new FakeProvider("primario");
  const original = primary.stream.bind(primary);
  primary.stream = async function* (p, format) {
    try {
      yield* original(p, format);
    } finally {
      closed = true;
    }
  };
  for await (const item of withFallback(primary).stream(prompt("Una web con formulario de contacto"), EstimationResult)) {
    assert.equal(item.kind, "text");
    break;
  }
  assert.ok(closed, "el generador del proveedor tiene que recibir return() para cortar la petición HTTP");
});
