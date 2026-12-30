/** POST /sessions/{id}/estimate-acb con un proveedor falso: el Critic responde lo que diga cada test. */

import assert from "node:assert/strict";
import { test } from "node:test";

import { parseSettings } from "../app/config.ts";
import { createApp } from "../app/main.ts";
import { type CriticFeedback, CriticFeedback as CriticFeedbackSchema, SessionEstimationResult } from "../app/schemas.ts";
import { createEstimator } from "../app/services/llm-service.ts";
import { type ChatPrompt } from "../app/services/providers.ts";
import { EMPTY_METADATA, ProjectMetadata } from "../app/sessions.ts";
import { FAKE_RESULT, RespondingProvider } from "./fake-provider.ts";

const FORM = { project_type: "web_saas", detail_level: "medium", output_format: "phases_table" } as const;
const TRANSCRIPT = "Queremos estimar Nimbus, un CRM con React y Postgres para el equipo comercial.";

const ACCEPT: CriticFeedback = { verdict: "accept", issues: [], confidence_in_review: 90 };
const MATH_ERROR: CriticFeedback = {
  verdict: "needs_iteration",
  issues: [
    {
      category: "unrealistic_estimate",
      severity: "critical",
      field_path: "total_cost_eur",
      description: "El coste se queda corto para el alcance",
      suggested_fix: "Revisa las horas",
    },
  ],
  confidence_in_review: 80,
};

/** BOSS_MAX_ITERATIONS=2, como el test de Python. El Critic responde, en orden, lo de `reviews` (el último se repite). */
function makeApp(reviews: CriticFeedback[]) {
  const provider = new RespondingProvider((_prompt, format) => {
    if (format === ProjectMetadata) return JSON.stringify(EMPTY_METADATA);
    if (format === CriticFeedbackSchema) return JSON.stringify(reviews.length > 1 ? reviews.shift() : reviews[0]);
    return JSON.stringify(FAKE_RESULT);
  });
  const settings = parseSettings({ OPENAI_API_KEY: "fake", BOSS_MAX_ITERATIONS: "2" });
  const app = createApp({ settings, estimator: createEstimator({ settings, provider }) });
  const actorPrompts = () => provider.calls.filter(({ format }) => format === SessionEstimationResult[FORM.detail_level]).map(({ prompt }) => prompt);
  return { app, actorPrompts };
}

async function createSession(app: ReturnType<typeof createApp>): Promise<string> {
  return (await (await app.request("/api/v1/sessions", { method: "POST" })).json()).session_id;
}

function turn(app: ReturnType<typeof createApp>, sessionId: string, path = "estimate-acb") {
  const body = new FormData();
  body.set("transcript", TRANSCRIPT);
  for (const [key, value] of Object.entries(FORM)) body.set(key, value);
  return app.request(`/api/v1/sessions/${sessionId}/${path}`, { method: "POST", body });
}

const lastUser = (prompt: ChatPrompt) => prompt.messages.at(-1)?.content ?? "";

test("accept a la primera: el resultado del actor, prompt v8, sin caché y el rastro de una ronda", async () => {
  const { app } = makeApp([ACCEPT]);
  const response = await turn(app, await createSession(app));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    result: FAKE_RESULT,
    prompt_version: "v8",
    cached: null,
    acb: {
      iterations: [{ iteration: 0, decision_after: "accept", critic_verdict: "accept", critic_confidence: 90, issue_summary: [] }],
      final_decision: "accept",
      iterations_run: 1,
    },
  });
});

test("iterate: el segundo actor recibe el feedback en <critic_feedback>, y después accept", async () => {
  const { app, actorPrompts } = makeApp([MATH_ERROR, ACCEPT]);
  const body = await (await turn(app, await createSession(app))).json();
  assert.equal(body.acb.final_decision, "accept");
  assert.deepEqual(
    body.acb.iterations.map(({ decision_after }: { decision_after: string }) => decision_after),
    ["iterate", "accept"],
  );
  const [first, second] = actorPrompts().map(lastUser);
  assert.doesNotMatch(first!, /critic_feedback/);
  assert.ok(
    second!.includes("- [critical] unrealistic_estimate en `total_cost_eur`: El coste se queda corto para el alcance (corrección sugerida: Revisa las horas)"),
  );
});

test("si el Critic nunca acepta, synthesize tras BOSS_MAX_ITERATIONS rondas: el borrador con sus salvedades y menos confianza", async () => {
  const { app } = makeApp([MATH_ERROR]);
  const body = await (await turn(app, await createSession(app))).json();
  assert.equal(body.acb.final_decision, "synthesize");
  assert.equal(body.acb.iterations_run, 2);
  assert.ok(body.result.summary.startsWith("⚠ Salvedades abiertas"));
  assert.ok(body.result.summary.includes("unrealistic_estimate"));
  assert.equal(body.result.total_cost_eur, FAKE_RESULT.total_cost_eur);
  assert.equal(body.result.confidence_pct, 40); // 80 / 2
});

test("al historial va un solo turno, con el resultado final y el prompt sin feedback", async () => {
  const { app, actorPrompts } = makeApp([MATH_ERROR, ACCEPT, ACCEPT]);
  const sessionId = await createSession(app);
  await turn(app, sessionId);
  const state = await (await app.request(`/api/v1/sessions/${sessionId}`)).json();
  assert.equal(state.turns, 1);
  assert.deepEqual([state.last_resolved_tier, state.last_tier_rule], ["default", "default"]);

  // El turno siguiente (sin ACB) ve un user y un assistant previos: el prompt sin <critic_feedback> y el resultado aceptado.
  await turn(app, sessionId, "estimate");
  const next = actorPrompts().at(-1)!;
  assert.equal(next.messages.length, 3);
  assert.doesNotMatch(next.messages[0]!.content, /critic_feedback/);
  assert.deepEqual(JSON.parse(next.messages[1]!.content), FAKE_RESULT);
});

test("una sesión que no existe es un 404", async () => {
  const { app } = makeApp([ACCEPT]);
  const response = await turn(app, "no-existe");
  assert.equal(response.status, 404);
  assert.deepEqual(await response.json(), { detail: "La sesión no existe" });
});
