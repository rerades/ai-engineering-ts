/**
 * Lo que v3 cambia respecto a v2: la respuesta es el objeto JSON de EstimationResult, no Markdown.
 * El system describe el esquema y las dos reglas que se validan (sumas y "Out of scope:"), y
 * output_format sigue eligiendo cómo se reparte el trabajo en fases.
 */

import assert from "node:assert/strict";
import { test } from "node:test";

import { renderEstimationPrompt } from "../../app/prompts/loader.ts";
import { type EstimationRequest, EstimationResult, OUT_OF_SCOPE_PREFIX } from "../../app/schemas.ts";

const BASE: EstimationRequest = {
  description: "Una clínica veterinaria quiere que sus clientes pidan cita online y reciban recordatorios",
  project_type: "web_saas",
  detail_level: "medium",
  output_format: "phases_table",
};

const system = renderEstimationPrompt(BASE, "v3").system;
const schemaBlock = /<output_schema>([\s\S]*)<\/output_schema>/.exec(system)?.[1] ?? "";

test("v3 describe en <output_schema> cada campo de EstimationResult", () => {
  const fields = [...Object.keys(EstimationResult.shape), ...Object.keys(EstimationResult.shape.phases.element.shape)];
  for (const field of fields) assert.ok(schemaBlock.includes(field), `falta ${field} en <output_schema>`);
});

test("v3 da las dos reglas que se validan: las sumas y el prefijo de confianza baja", () => {
  assert.match(schemaBlock, /total_hours.*suma/i);
  assert.match(schemaBlock, /total_cost_eur.*suma/i);
  assert.ok(schemaBlock.includes(OUT_OF_SCOPE_PREFIX));
});

test("v3 ya no pide Markdown; v2 sí", () => {
  assert.doesNotMatch(system, /Markdown/);
  assert.match(renderEstimationPrompt(BASE, "v2").system, /Markdown/);
});

test("v2 y v3 solo difieren en el system: el user es el mismo", () => {
  assert.equal(renderEstimationPrompt(BASE, "v3").user, renderEstimationPrompt(BASE, "v2").user);
});
