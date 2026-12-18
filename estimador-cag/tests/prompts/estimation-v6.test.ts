/**
 * Lo que v6 cambia respecto a v5: el system lleva <audience>, con una rama por tier. Fuera de una sesión el tier
 * es default.
 */

import assert from "node:assert/strict";
import { test } from "node:test";

import { renderEstimationPrompt } from "../../app/prompts/loader.ts";
import type { EstimationRequest } from "../../app/schemas.ts";
import { EMPTY_METADATA, Tier } from "../../app/sessions.ts";

const BASE: EstimationRequest = {
  description: "Una app para que los socios de un club náutico reserven amarres",
  project_type: "mobile_app",
  detail_level: "medium",
  output_format: "phases_table",
};
const SUMMARY = "El cliente pidió una app de reservas de amarres llamada Proyecto Faro.";

const AUDIENCE = /\n## Audiencia\n<audience>\n[\s\S]*?<\/audience>\n/;
const render = (tier?: Tier) => renderEstimationPrompt(BASE, "v6", EMPTY_METADATA, SUMMARY, tier);

test("v6 sin el bloque <audience> es v5: system y user", () => {
  for (const tier of Tier.options) {
    const v6 = render(tier);
    const v5 = renderEstimationPrompt(BASE, "v5", EMPTY_METADATA, SUMMARY);
    assert.equal(v6.system.replace(AUDIENCE, ""), v5.system, tier);
    assert.equal(v6.user, v5.user);
  }
});

test("v6: cada tier tiene su propia rama en <audience>, y sin tier es default", () => {
  const blocks = Tier.options.map((tier) => AUDIENCE.exec(render(tier).system)?.[0]);
  assert.equal(new Set(blocks).size, Tier.options.length);
  assert.equal(render().system, render("default").system);
  assert.ok(blocks[Tier.options.indexOf("executive")]!.includes("tres riesgos principales"));
});

test("v6: <audience> va después de <resumen_conversacion>", () => {
  const { system } = render("pm");
  assert.ok(system.indexOf("</resumen_conversacion>") < system.indexOf("<audience>"));
});
