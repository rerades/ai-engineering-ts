/**
 * Lo que v2 cambia respecto a v1, y nada más: una regla para cuadrar los números.
 * Si v2 dejara de diferenciarse de v1 en esto, comparar las dos no mediría nada.
 */

import assert from "node:assert/strict";
import { test } from "node:test";

import { renderEstimationPrompt } from "../../app/prompts/loader.ts";
import type { EstimationRequest } from "../../app/schemas.ts";

const SUM_RULE = "suma las horas de las partidas una a una";
const TOTAL_ROW = "La última fila es **Total**";

const BASE: EstimationRequest = {
  description: "Una clínica veterinaria quiere que sus clientes pidan cita online y reciban recordatorios",
  project_type: "web_saas",
  detail_level: "medium",
  output_format: "phases_table",
};

test("v2 pide sumar las partidas antes del total; v1 no", () => {
  assert.ok(renderEstimationPrompt(BASE, "v2").system.includes(SUM_RULE));
  assert.ok(!renderEstimationPrompt(BASE, "v1").system.includes(SUM_RULE));
});

test("en v2, phases_table pide una fila Total; v1 no, ni v2 con otro formato", () => {
  assert.ok(renderEstimationPrompt(BASE, "v2").system.includes(TOTAL_ROW));
  assert.ok(!renderEstimationPrompt(BASE, "v1").system.includes(TOTAL_ROW));
  assert.ok(!renderEstimationPrompt({ ...BASE, output_format: "narrative" }, "v2").system.includes(TOTAL_ROW));
});

test("v1 y v2 solo difieren en el system: el user es el mismo", () => {
  assert.equal(renderEstimationPrompt(BASE, "v2").user, renderEstimationPrompt(BASE, "v1").user);
});
