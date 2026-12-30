import assert from "node:assert/strict";
import { test } from "node:test";

import type { CriticFeedback, EstimationResult } from "../app/schemas.ts";
import { runBoss } from "../app/services/boss.ts";

const draft = (totalCost = 25_000, confidence = 70): EstimationResult => ({
  summary: "CRM a medida para el equipo comercial.",
  confidence_pct: confidence,
  phases: [
    { name: "Descubrimiento", hours: 100, cost_eur: 5_000, summary: "Talleres y spike técnico." },
    { name: "Construcción", hours: 400, cost_eur: totalCost - 5_000, summary: "El alcance acordado." },
  ],
  total_hours: 500,
  total_cost_eur: totalCost,
  duration_weeks: 6,
  team: "2 desarrolladores full-stack",
});

const ACCEPT: CriticFeedback = { verdict: "accept", issues: [], confidence_in_review: 90 };
const critical = (category: CriticFeedback["issues"][number]["category"] = "unrealistic_estimate"): CriticFeedback => ({
  verdict: "needs_iteration",
  issues: [
    {
      category,
      severity: "critical",
      field_path: "total_cost_eur",
      description: "El coste se queda corto para el alcance",
      suggested_fix: "Recalcula los totales",
    },
  ],
  confidence_in_review: 80,
});
const REJECT: CriticFeedback = {
  verdict: "reject",
  issues: [
    { category: "scope_mismatch", severity: "critical", field_path: "summary", description: "Pidió una app móvil y recibió una web", suggested_fix: null },
  ],
  confidence_in_review: 85,
};

/** Un actor que guarda el feedback de cada llamada, y un critic que responde, en orden, lo del guion. */
function scripted(reviews: CriticFeedback[], makeDraft = (call: number) => draft(25_000 + call)) {
  const feedbacks: (CriticFeedback | null)[] = [];
  const actor = async (feedback: CriticFeedback | null) => {
    feedbacks.push(feedback);
    return makeDraft(feedbacks.length - 1);
  };
  const critic = async () => reviews.shift() ?? assert.fail("el critic no tiene más respuestas");
  return { actor, critic, feedbacks };
}

test("accept a la primera: una ronda y el borrador tal cual", async () => {
  const { actor, critic, feedbacks } = scripted([ACCEPT], () => draft());
  const { result, trace } = await runBoss(actor, critic, 2);
  assert.deepEqual(result, draft());
  assert.equal(trace.final_decision, "accept");
  assert.equal(trace.iterations_run, 1);
  assert.deepEqual(feedbacks, [null]);
});

test("iterate y después accept: el actor recibe en la segunda llamada el feedback de la primera", async () => {
  const feedback = critical();
  const { actor, critic, feedbacks } = scripted([feedback, ACCEPT]);
  const { result, trace } = await runBoss(actor, critic, 3);
  assert.equal(trace.final_decision, "accept");
  assert.equal(trace.iterations_run, 2);
  assert.deepEqual(feedbacks, [null, feedback]);
  assert.equal(result.total_cost_eur, 25_001, "el que se acepta es el segundo borrador");
});

test("sin converger en maxIterations: synthesize, con el último borrador, sus cifras, los issues delante y la confianza a la mitad", async () => {
  const { actor, critic } = scripted([critical(), critical()], () => draft());
  const { result, trace } = await runBoss(actor, critic, 2);
  assert.equal(trace.final_decision, "synthesize");
  assert.equal(trace.iterations_run, 2);
  assert.deepEqual(
    { ...result, summary: "", confidence_pct: 0 },
    { ...draft(), summary: "", confidence_pct: 0 },
    "fases, totales, duración y equipo no cambian",
  );
  assert.ok(result.summary.startsWith("⚠ Salvedades abiertas"));
  assert.ok(result.summary.includes("- [critical] unrealistic_estimate (total_cost_eur): El coste se queda corto para el alcance"));
  assert.ok(result.summary.endsWith(draft().summary));
  assert.equal(result.confidence_pct, 35); // max(30, 70 / 2)
});

test("la confianza de synthesize no baja de 30, y un summary largo se corta en el máximo del esquema", async () => {
  const long = { ...draft(25_000, 40), summary: "x".repeat(1500) };
  const { actor, critic } = scripted([REJECT], () => long);
  const { result } = await runBoss(actor, critic, 3);
  assert.equal(result.confidence_pct, 30);
  assert.equal(result.summary.length, 1500);
});

test("reject salta a synthesize sin más rondas, y el borrador sobrevive con sus salvedades", async () => {
  const { actor, critic, feedbacks } = scripted([REJECT], () => draft());
  const { result, trace } = await runBoss(actor, critic, 4);
  assert.equal(feedbacks.length, 1);
  assert.equal(trace.final_decision, "synthesize");
  assert.ok(result.summary.startsWith("⚠ Salvedades abiertas"));
  assert.ok(result.summary.includes("scope_mismatch"));
  assert.equal(result.total_cost_eur, 25_000);
});

test("synthesize sobre un borrador fuera de alcance lo deja como está: sigue empezando por Out of scope: y con poca confianza", async () => {
  const outOfScope = {
    ...draft(0, 10),
    summary: "Out of scope: no es un proyecto de software.",
    phases: [{ name: "Not estimated", hours: 1, cost_eur: 0, summary: "Sin datos para estimar." }],
    total_hours: 1,
    duration_weeks: 1,
  };
  const { actor, critic } = scripted([REJECT], () => outOfScope);
  const { result, trace } = await runBoss(actor, critic, 3);
  assert.equal(trace.final_decision, "synthesize");
  assert.deepEqual(result, outOfScope);
});

test("maxIterations menor que 1 es un error", async () => {
  const { actor, critic } = scripted([]);
  await assert.rejects(runBoss(actor, critic, 0), /al menos 1/);
});

test("el trace guarda una entrada por ronda, con la decisión y los issues de cada una", async () => {
  const { actor, critic } = scripted([critical(), critical("phase_imbalance"), ACCEPT]);
  const { trace } = await runBoss(actor, critic, 4);
  assert.deepEqual(
    trace.iterations.map(({ iteration, decision_after, critic_verdict, issue_summary }) => ({ iteration, decision_after, critic_verdict, issue_summary })),
    [
      { iteration: 0, decision_after: "iterate", critic_verdict: "needs_iteration", issue_summary: ["[critical] unrealistic_estimate @ total_cost_eur"] },
      { iteration: 1, decision_after: "iterate", critic_verdict: "needs_iteration", issue_summary: ["[critical] phase_imbalance @ total_cost_eur"] },
      { iteration: 2, decision_after: "accept", critic_verdict: "accept", issue_summary: [] },
    ],
  );
  assert.equal(trace.iterations_run, 3);
});
