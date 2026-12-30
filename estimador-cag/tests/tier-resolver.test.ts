/** Los mismos casos que test_tier_resolver.py de la versión Python, más los equivalentes en español. */

import assert from "node:assert/strict";
import { test } from "node:test";

import { EMPTY_METADATA, resolveTier } from "../app/sessions.ts";

test("sin nada que dispare una regla, el tier es default", () => {
  assert.deepEqual(resolveTier("A CRM for the sales team with contacts and pipelines.", EMPTY_METADATA), { tier: "default", rule: "default" });
});

test("el tier que elige quien llama gana a todas las reglas", () => {
  assert.deepEqual(resolveTier("We signed the NDA and run HIPAA workloads.", EMPTY_METADATA, "pm"), { tier: "pm", rule: "explicit_override" });
});

test("un NDA en la transcripción da executive", () => {
  assert.deepEqual(resolveTier("Heads-up, we signed an NDA before this call.", EMPTY_METADATA), { tier: "executive", rule: "nda_detected" });
  assert.deepEqual(resolveTier("Antes de nada: hay un acuerdo de confidencialidad con el cliente.", EMPTY_METADATA), {
    tier: "executive",
    rule: "nda_detected",
  });
});

test("un NDA en el alcance acordado da executive", () => {
  assert.deepEqual(resolveTier("Just a follow up.", { ...EMPTY_METADATA, agreed_scope: "Under embargo until Q4." }), {
    tier: "executive",
    rule: "nda_detected",
  });
});

test("una normativa da executive", () => {
  assert.deepEqual(resolveTier("The platform must be HIPAA-compliant from day one.", EMPTY_METADATA), { tier: "executive", rule: "regulatory_context" });
  assert.deepEqual(resolveTier("Tiene que cumplir el RGPD desde el primer día.", EMPTY_METADATA), { tier: "executive", rule: "regulatory_context" });
});

test("dos o más palabras técnicas distintas dan developer", () => {
  assert.deepEqual(resolveTier("We run microservices on Kubernetes with a Terraform pipeline.", EMPTY_METADATA), {
    tier: "developer",
    rule: "technical_audience",
  });
  assert.deepEqual(resolveTier("Son microservicios en Kubernetes.", EMPTY_METADATA), { tier: "developer", rule: "technical_audience" });
});

test("una sola palabra técnica no basta para developer, aunque se repita", () => {
  assert.equal(resolveTier("We deploy with docker today, that's it.", EMPTY_METADATA).tier, "default");
  assert.equal(resolveTier("Docker en local y docker en producción.", EMPTY_METADATA).tier, "default");
});

test("un equipo de dos personas en los metadatos da pm", () => {
  assert.deepEqual(resolveTier("Just two of us building this MVP.", { ...EMPTY_METADATA, assumed_team_size: 2 }), { tier: "pm", rule: "low_budget_pm" });
  assert.equal(resolveTier("Just three of us building this MVP.", { ...EMPTY_METADATA, assumed_team_size: 3 }).tier, "default");
});

test("el NDA va antes que el equipo pequeño en la cadena: gana la primera que se cumple", () => {
  assert.deepEqual(resolveTier("Just two of us — and we signed an NDA last week.", { ...EMPTY_METADATA, assumed_team_size: 2 }), {
    tier: "executive",
    rule: "nda_detected",
  });
});

test("una normativa entre las tecnologías de los metadatos da executive", () => {
  assert.deepEqual(resolveTier("Migrate to a new payments stack.", { ...EMPTY_METADATA, mentioned_technologies: ["Stripe", "PCI-DSS"] }), {
    tier: "executive",
    rule: "regulatory_context",
  });
});
