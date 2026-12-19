/** El Critic: las reglas de su esquema, su prompt y cómo lo llama el turno con Actor-Critic-Boss. */

import assert from "node:assert/strict";
import { test } from "node:test";

import { parseSettings } from "../app/config.ts";
import { createApp } from "../app/main.ts";
import { renderCriticPrompt } from "../app/prompts/loader.ts";
import { CriticFeedback, EstimationResult } from "../app/schemas.ts";
import { createEstimator } from "../app/services/llm-service.ts";
import { EMPTY_METADATA, ProjectMetadata } from "../app/sessions.ts";
import { FAKE_RESULT, RespondingProvider } from "./fake-provider.ts";

const issue = (severity: "critical" | "major" | "minor") => ({
  category: "math_error" as const,
  severity,
  field_path: "total_cost_eur",
  description: "Las fases no suman el total",
  suggested_fix: null,
});

test("accept con issues vacío es válido; reject sin issues, no", () => {
  assert.ok(CriticFeedback.safeParse({ verdict: "accept", issues: [], confidence_in_review: 80 }).success);
  assert.ok(!CriticFeedback.safeParse({ verdict: "reject", issues: [], confidence_in_review: 20 }).success);
});

test("needs_iteration exige un issue critical o major: con solo minors no valida", () => {
  const parse = (severity: "critical" | "major" | "minor") => CriticFeedback.safeParse({ verdict: "needs_iteration", issues: [issue(severity)], confidence_in_review: 70 });
  assert.ok(parse("critical").success);
  assert.ok(parse("major").success);
  const minor = parse("minor");
  assert.ok(!minor.success);
  assert.deepEqual(minor.error.issues.map(({ path }) => path), [["verdict"]]);
});

test("el prompt del Critic lleva la transcripción literal, lo que se sabe del proyecto, el tier, el detalle y cada fase con su índice", () => {
  const transcript = `CRM con <form> & "comillas" para el equipo comercial`;
  const metadata: ProjectMetadata = { project_name: "Nimbus", assumed_team_size: 3, mentioned_technologies: ["React", "Postgres"], agreed_scope: null };
  const { system, user } = renderCriticPrompt({ transcript, metadata, tier: "pm", detail_level: "detailed", result: FAKE_RESULT });
  assert.match(system, /auditor independiente/);
  assert.ok(user.includes(`<transcripcion_original>\n${transcript}\n</transcripcion_original>`));
  assert.ok(user.includes("- project_name: Nimbus\n- assumed_team_size: 3\n- mentioned_technologies: React, Postgres\n- agreed_scope: aún sin acordar"));
  assert.ok(user.includes("Tier de la audiencia: pm\nNivel de detalle: detailed"));
  assert.ok(user.includes("- índice 0: Diseño | 20 h | 1000 EUR\n  summary: Wireframes y diseño visual de las páginas.\n- índice 1: Desarrollo | 60 h"));
  assert.ok(user.includes("total_hours: 80\ntotal_cost_eur: 4000\nduration_weeks: 3"));
  for (const text of [system, user]) assert.doesNotMatch(text, /\{\{|\{%|%\}|\}\}/);

  const empty = renderCriticPrompt({ transcript, metadata: EMPTY_METADATA, tier: "default", detail_level: "medium", result: FAKE_RESULT }).user;
  assert.ok(empty.includes("- project_name: desconocido\n- assumed_team_size: desconocido\n- mentioned_technologies: ninguna"));
});

const FORM = { project_type: "web_saas", detail_level: "medium", output_format: "phases_table" } as const;
const TRANSCRIPT = "Queremos estimar Nimbus, un CRM con React y Postgres para el equipo comercial.";

/** Un turno con ACB contra un estimador cuyo Critic responde `critic`; devuelve el cuerpo y las llamadas de cada proveedor. */
async function acbTurn(critic: () => string, { separateCritic = false } = {}) {
  const respond = (format: unknown) => (format === ProjectMetadata ? JSON.stringify(EMPTY_METADATA) : format === CriticFeedback ? critic() : JSON.stringify(FAKE_RESULT));
  const provider = new RespondingProvider((_prompt, format) => respond(format));
  const criticProvider = separateCritic ? new RespondingProvider((_prompt, format) => respond(format)) : undefined;
  const settings = parseSettings({ OPENAI_API_KEY: "fake" });
  const app = createApp({ settings, estimator: createEstimator({ settings, provider, criticProvider }) });
  const { session_id } = await (await app.request("/api/v1/sessions", { method: "POST" })).json();
  const body = new FormData();
  body.set("transcript", TRANSCRIPT);
  for (const [key, value] of Object.entries(FORM)) body.set(key, value);
  const response = await app.request(`/api/v1/sessions/${session_id}/estimate-acb`, { method: "POST", body });
  assert.equal(response.status, 200);
  return { body: await response.json(), provider, criticProvider };
}

test("el Critic recibe su prompt con el esquema CriticFeedback, y con CRITIC_MODEL va por su propio proveedor", async () => {
  const accept = () => JSON.stringify({ verdict: "accept", issues: [], confidence_in_review: 90 });
  const shared = await acbTurn(accept);
  const criticCalls = shared.provider.calls.filter(({ format }) => format === CriticFeedback);
  assert.equal(criticCalls.length, 1);
  assert.match(criticCalls[0]!.prompt.system, /auditor independiente/);
  assert.ok(criticCalls[0]!.prompt.messages[0]!.content.includes(TRANSCRIPT));
  assert.equal(shared.body.acb.iterations[0].critic_confidence, 90);

  const separate = await acbTurn(accept, { separateCritic: true });
  assert.deepEqual(separate.provider.calls.map(({ format }) => format), [EstimationResult, ProjectMetadata]);
  assert.deepEqual(separate.criticProvider!.calls.map(({ format }) => format), [CriticFeedback]);
});

test("si el Critic falla o nunca valida, cuenta como accept con confianza 0 y el turno sale con el borrador del actor", async () => {
  for (const critic of [() => "no es json", () => JSON.stringify({ verdict: "reject", issues: [], confidence_in_review: 50 })]) {
    const { body, provider } = await acbTurn(critic);
    assert.equal(provider.calls.filter(({ format }) => format === CriticFeedback).length, 3, "CRITIC_MAX_ATTEMPTS");
    assert.deepEqual(body.result, FAKE_RESULT);
    assert.equal(body.acb.final_decision, "accept");
    assert.deepEqual(body.acb.iterations[0], { iteration: 0, decision_after: "accept", critic_verdict: "accept", critic_confidence: 0, issue_summary: [] });
  }
});
