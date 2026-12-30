/**
 * Prueba real contra las dos APIs (gasta tokens). Envía la misma transcripción dos veces a cada una
 * y comprueba que las respuestas tienen la misma forma, los mismos tokens de entrada (mismo prompt),
 * coste no nulo en la primera llamada y cached: true en la segunda.
 *
 *   node scripts/compare-live.ts <url-python> <url-ts> <transcripción.md>
 *   node scripts/compare-live.ts http://127.0.0.1:8000 http://127.0.0.1:8001 ../fixtures/transcripcion-01.md
 */

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const [pythonUrl, tsUrl, fixture] = process.argv.slice(2);
if (!pythonUrl || !tsUrl || !fixture) throw new Error("Uso: node scripts/compare-live.ts <url-python> <url-ts> <transcripción.md>");

const transcription = await readFile(fixture, "utf8");
const shape = (body: Record<string, unknown>) => Object.fromEntries(Object.entries(body).map(([key, value]) => [key, value === null ? "null" : typeof value]));

async function estimate(baseUrl: string): Promise<Record<string, unknown>> {
  const response = await fetch(`${baseUrl}/api/v1/estimate`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ transcription }),
  });
  assert.equal(response.status, 200, `${baseUrl}: ${await response.clone().text()}`);
  return response.json();
}

const results: Record<string, { first: Record<string, unknown>; second: Record<string, unknown> }> = {};
for (const [name, url] of [
  ["python", pythonUrl],
  ["ts", tsUrl],
] as const) {
  const first = await estimate(url);
  const second = await estimate(url);
  assert.equal(first.cached, false, `${name}: la primera llamada no debe venir de la caché`);
  assert.equal(typeof first.cost_usd, "number", `${name}: cost_usd debe venir de OpenRouter`);
  assert.equal(second.cached, true, `${name}: la segunda llamada debe venir de la caché`);
  assert.equal(second.cost_usd, 0, `${name}: un hit de caché no cuesta nada`);
  assert.equal(second.estimation, first.estimation, `${name}: el hit devuelve el mismo texto`);
  results[name] = { first, second };
}

const { python, ts } = results;
assert.ok(python && ts);
assert.deepEqual(shape(ts.first), shape(python.first), "misma forma de respuesta");
assert.equal(ts.first.model, python.first.model, "mismo modelo");
assert.equal(ts.first.input_tokens, python.first.input_tokens, "mismos tokens de entrada: el prompt es idéntico");

for (const [name, { first }] of Object.entries(results)) {
  process.stdout.write(
    `${name.padEnd(6)} model=${first.model} input_tokens=${first.input_tokens} output_tokens=${first.output_tokens} cost_usd=${first.cost_usd}\n`,
  );
}
process.stdout.write("OK: misma forma, mismos tokens de entrada, coste real y caché en las dos versiones\n");
