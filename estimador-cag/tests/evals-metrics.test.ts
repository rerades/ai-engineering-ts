/** Las métricas deterministas de evals/metrics.ts, caso a caso. */

import assert from "node:assert/strict";
import { test } from "node:test";

import type { z } from "zod";

import type { EstimationResult } from "../app/schemas.ts";
import { contentRecall, costBounds, GoldenCase, runAllMetrics, schemaAdherence } from "../evals/metrics.ts";

const golden = (fields: Partial<z.input<typeof GoldenCase>> = {}) =>
  GoldenCase.parse({ id: "case-test", transcript: "A".repeat(25) + " plain transcript", project_type: "web_saas", ...fields });

const good = (total = 25_000): EstimationResult => ({
  summary: "CRM a medida para el equipo comercial.",
  confidence_pct: 70,
  phases: [
    { name: "Descubrimiento", hours: 100, cost_eur: 5_000, summary: "Talleres y spike técnico." },
    { name: "Construcción", hours: 400, cost_eur: total - 5_000, summary: "Funcionalidades en React + Postgres." },
  ],
  total_hours: 500,
  total_cost_eur: total,
  duration_weeks: 5,
  team: "2 desarrolladores full-stack",
});

const outOfScope: EstimationResult = {
  summary: "Out of scope: demasiado vago para dimensionarlo.",
  confidence_pct: 10,
  phases: [{ name: "Not estimated", hours: 1, cost_eur: 0, summary: "No se puede dimensionar sin más información." }],
  total_hours: 1,
  total_cost_eur: 0,
  duration_weeks: 1,
  team: "n/a",
};

test("schema_adherence pasa con un resultado que cuadra", () => {
  assert.deepEqual(schemaAdherence(golden(), good()), { name: "schema_adherence", score: 1, passed: true, details: "schema ok" });
});

test("schema_adherence marca las sumas que no cuadran, la falta de Out of scope: y un número de fases fuera de rango", () => {
  const broken = { ...good(), total_cost_eur: 1, total_hours: 2, confidence_pct: 10 };
  const result = schemaAdherence(golden({ expected_phase_count_range: [4, 6] }), broken);
  assert.equal(result.passed, false);
  assert.equal(result.score, 0);
  assert.equal(
    result.details,
    "phases sum (25000) != total_cost_eur (1); phases hours (500) != total_hours (2); low confidence missing 'Out of scope:' prefix; phase count 2 outside [4, 6]",
  );
});

test("cost_bounds pasa dentro de los rangos y marca un coste fuera", () => {
  assert.ok(costBounds(golden({ expected_cost_range_eur: [15_000, 60_000], expected_duration_weeks_range: [2, 12] }), good()).passed);
  const expensive = costBounds(golden({ expected_cost_range_eur: [5_000, 10_000] }), good(25_000));
  assert.equal(expensive.passed, false);
  assert.equal(expensive.details, "cost 25000 EUR outside [5000, 10000]");
  assert.equal(costBounds(golden({ expected_duration_weeks_range: [6, 12] }), good()).details, "duration 5w outside [6, 12]");
});

test("cost_bounds exige el sobre fuera de alcance (0 € y 1 semana) si el caso lo espera", () => {
  const oos = golden({ expected_out_of_scope: true });
  assert.ok(costBounds(oos, outOfScope).passed);
  assert.equal(costBounds(oos, good()).passed, false);
});

test("content_recall busca los términos en el summary y en las fases, sin mayúsculas, y basta una de las tecnologías", () => {
  assert.ok(contentRecall(golden({ expected_in_summary: ["crm"], expected_technologies_any_of: ["Angular", "react"] }), good()).passed);
  const missing = contentRecall(golden({ expected_in_summary: ["mobile app"], expected_technologies_any_of: ["Angular"] }), good());
  assert.equal(missing.passed, false);
  assert.equal(missing.details, 'missing in summary: ["mobile app"]; none of ["Angular"] mentioned anywhere');
});

test("content_recall no aplica a un caso fuera de alcance", () => {
  assert.ok(contentRecall(golden({ expected_out_of_scope: true, expected_in_summary: ["lo que sea"] }), outOfScope).passed);
});

test("runAllMetrics devuelve las tres en orden", () => {
  const results = runAllMetrics(golden({ expected_in_summary: ["CRM"], expected_technologies_any_of: ["React"], expected_cost_range_eur: [10_000, 50_000] }), good());
  assert.deepEqual(results.map(({ name }) => name), ["schema_adherence", "cost_bounds", "content_recall"]);
  assert.ok(results.every(({ passed }) => passed));
});
