/**
 * Lo que v7 cambia respecto a v6: el user lleva <critic_feedback> cuando el Boss vuelve a llamar al actor con lo
 * que marcó el Critic. Sin feedback es v6 tal cual.
 */

import assert from "node:assert/strict";
import { test } from "node:test";

import { renderEstimationPrompt } from "../../app/prompts/loader.ts";
import type { CriticFeedback, EstimationRequest } from "../../app/schemas.ts";
import { EMPTY_METADATA, Tier } from "../../app/sessions.ts";

const BASE: EstimationRequest = {
  description: "Una app para que los socios de un club náutico reserven amarres",
  project_type: "mobile_app",
  detail_level: "medium",
  output_format: "phases_table",
};
const SUMMARY = "El cliente pidió una app de reservas de amarres llamada Proyecto Faro.";

const FEEDBACK: CriticFeedback = {
  verdict: "needs_iteration",
  issues: [
    {
      category: "unrealistic_estimate",
      severity: "critical",
      field_path: "total_cost_eur",
      description: "4.000 € se queda corto para el alcance",
      suggested_fix: "Revisa las horas",
    },
    { category: "tier_mismatch", severity: "minor", field_path: "summary", description: "Demasiada jerga", suggested_fix: null },
  ],
  confidence_in_review: 80,
};

const render = (feedback: CriticFeedback | null, tier: Tier = "default") => renderEstimationPrompt(BASE, "v7", EMPTY_METADATA, SUMMARY, tier, feedback);

test("v7 sin feedback es v6: system y user", () => {
  for (const tier of Tier.options) {
    const v6 = renderEstimationPrompt(BASE, "v6", EMPTY_METADATA, SUMMARY, tier);
    assert.deepEqual([render(null, tier).system, render(null, tier).user], [v6.system, v6.user], tier);
  }
});

test("v7: el feedback va al final del user, un issue por línea, con la corrección solo si la hay", () => {
  const { system, user } = render(FEEDBACK);
  assert.equal(system, render(null).system, "el system no cambia");
  const block = /\n\n<critic_feedback>\n([\s\S]*)\n<\/critic_feedback>$/.exec(user);
  assert.deepEqual(block?.[1]?.split("\n"), [
    "- [critical] unrealistic_estimate en `total_cost_eur`: 4.000 € se queda corto para el alcance (corrección sugerida: Revisa las horas)",
    "- [minor] tier_mismatch en `summary`: Demasiada jerga",
  ]);
  assert.ok(user.startsWith(render(null).user), "lo de antes no cambia");
});
