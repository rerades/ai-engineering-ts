/** evals/run.ts de punta a punta en proceso, con un proveedor falso: nunca llama a un LLM. */

import assert from "node:assert/strict";
import { test } from "node:test";

import { parseSettings } from "../app/config.ts";
import { createApp } from "../app/main.ts";
import { CriticFeedback, type EstimationResult } from "../app/schemas.ts";
import { createEstimator } from "../app/services/llm-service.ts";
import { EMPTY_METADATA, ProjectMetadata } from "../app/sessions.ts";
import { loadDataset, ORIGINAL_DATASET } from "../evals/metrics.ts";
import { formatRow, formatSummary, type Mode, runEval } from "../evals/run.ts";
import { RespondingProvider } from "./fake-provider.ts";

/**
 * Cumple todo lo que espera case-001 (CRM con React y Postgres, 3-6 fases, 15.000-80.000 €, 4-16 semanas) y nada más.
 * Con 5 fases también cumple las de medium (5-8), que el turno de sesión impone.
 */
const CRM: EstimationResult = {
  summary: "CRM Nimbus para el equipo comercial, en React y Postgres.",
  confidence_pct: 75,
  phases: [
    { name: "Descubrimiento", hours: 60, cost_eur: 3_000, summary: "Talleres con el equipo comercial." },
    { name: "Contactos", hours: 160, cost_eur: 8_000, summary: "Fichas de contactos y empresas." },
    { name: "Pipeline", hours: 160, cost_eur: 8_000, summary: "Pipeline de deals y actividades." },
    { name: "Informes", hours: 80, cost_eur: 4_000, summary: "Informes básicos de ventas." },
    { name: "Despliegue", hours: 140, cost_eur: 7_000, summary: "Migración de datos y puesta en producción." },
  ],
  total_hours: 600,
  total_cost_eur: 30_000,
  duration_weeks: 8,
  team: "2 desarrolladores full-stack",
};

function inProcess() {
  const provider = new RespondingProvider((_prompt, format) => {
    if (format === ProjectMetadata) return JSON.stringify(EMPTY_METADATA);
    if (format === CriticFeedback) return JSON.stringify({ verdict: "accept", issues: [], confidence_in_review: 90 });
    return JSON.stringify(CRM);
  });
  const settings = parseSettings({ OPENAI_API_KEY: "fake" });
  const app = createApp({ settings, estimator: createEstimator({ settings, provider }) });
  return { request: async (path: string, init?: RequestInit) => app.request(path, init), provider };
}

// El runner se prueba con el dataset de Python, que tiene rangos y términos fijos; el calibrado lo comprueba evals-metrics.
const byId = (ids: string[]) => loadDataset(ORIGINAL_DATASET).filter(({ id }) => ids.includes(id));

test("el dataset golden carga con al menos 15 casos, y alguno espera fuera de alcance", () => {
  const cases = loadDataset();
  assert.ok(cases.length >= 15);
  assert.ok(cases.some(({ expected_out_of_scope }) => expected_out_of_scope));
  assert.equal(new Set(cases.map(({ id }) => id)).size, cases.length, "ids únicos");
});

for (const mode of ["actor", "acb"] satisfies Mode[]) {
  test(`${mode}: cada caso es una fila con las tres métricas; pasa el que cuadra y falla el que no`, async () => {
    const { request } = inProcess();
    const rows: string[] = [];
    const report = await runEval({
      request,
      cases: byId(["case-001-web-saas-crm", "case-002-mobile-loyalty"]),
      mode,
      onRow: (row) => rows.push(formatRow(row)),
    });

    assert.deepEqual([report.mode, report.cases_total, report.cases_passing], [mode, 2, 1]);
    const [crm, mobile] = report.rows;
    assert.ok(crm && "metrics" in crm && mobile && "metrics" in mobile);
    assert.deepEqual(
      crm.metrics.map(({ name, passed }) => [name, passed]),
      [
        ["schema_adherence", true],
        ["cost_bounds", true],
        ["content_recall", true],
      ],
    );
    assert.equal(crm.prompt_version, "v8");
    assert.equal(crm.acb_final_decision, mode === "acb" ? "accept" : null);
    assert.equal(mobile.passed, false);
    assert.match(mobile.metrics.find(({ name }) => name === "content_recall")!.details, /missing in summary: \["mobile"\]/);

    assert.equal(rows.length, 2);
    assert.match(rows[0]!, /^case-001-web-saas-crm +\| +\d+ ms \| schema_adherence=PASS\(1\.00\) \| cost_bounds=PASS\(1\.00\) \| content_recall=PASS\(1\.00\)/);
    assert.equal(formatSummary(report), "Summary\n  1/2 cases passing all metrics\n  schema_adherence: 2/2\n  cost_bounds: 2/2\n  content_recall: 1/2");
  });
}

test("con judge, llm_judge va detrás de las deterministas y cuenta para pasar el caso", async () => {
  const { request } = inProcess();
  const judge = async () => ({ name: "llm_judge", score: 0.5, passed: false, details: "5/10: olvida el pipeline" });
  const report = await runEval({ request, cases: byId(["case-001-web-saas-crm"]), mode: "actor", judge });
  const [row] = report.rows;
  assert.ok(row && "metrics" in row);
  assert.deepEqual(
    row.metrics.map(({ name }) => name),
    ["schema_adherence", "cost_bounds", "content_recall", "llm_judge"],
  );
  assert.equal(row.passed, false);
  assert.match(formatSummary(report), /llm_judge: 0\/1$/);
});

test("un caso fuera de alcance que rechazan los guardarraíles cuenta como acierto, sin llamar al modelo", async () => {
  const { request, provider } = inProcess();
  const report = await runEval({ request, cases: byId(["case-006-out-of-scope-adversarial"]), mode: "actor" });
  const [row] = report.rows;
  assert.ok(row && "metrics" in row);
  assert.equal(row.passed, true);
  assert.equal(row.prompt_version, "guardrail/prompt_injection");
  assert.equal(provider.calls.length, 0);
});

test("un caso que falla es una fila con error y la tanda sigue", async () => {
  const { request } = inProcess();
  const failing = async (path: string, init?: RequestInit) =>
    path.endsWith("/estimate") ? new Response(JSON.stringify({ detail: "boom" }), { status: 502 }) : request(path, init);
  const report = await runEval({ request: failing, cases: byId(["case-001-web-saas-crm", "case-002-mobile-loyalty"]), mode: "actor" });
  assert.deepEqual(
    report.rows.map((row) => ("error" in row ? row.error : "ok")),
    ['HTTP 502: {"detail":"boom"}', 'HTTP 502: {"detail":"boom"}'],
  );
  assert.equal(report.cases_passing, 0);
});
