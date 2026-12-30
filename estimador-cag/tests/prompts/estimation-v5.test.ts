/**
 * Lo que v5 cambia respecto a v4: el system lleva <resumen_conversacion> con el resumen de los turnos que salieron
 * de la ventana, y explica que los anclados siguen literales. Sin resumen (fuera de una sesión) el bloque va vacío.
 */

import assert from "node:assert/strict";
import { test } from "node:test";

import { renderConversationSummaryPrompt, renderEstimationPrompt } from "../../app/prompts/loader.ts";
import type { EstimationRequest } from "../../app/schemas.ts";
import { EMPTY_METADATA } from "../../app/sessions.ts";
import { FAKE_RESULT } from "../fake-provider.ts";

const BASE: EstimationRequest = {
  description: "Una app para que los socios de un club náutico reserven amarres",
  project_type: "mobile_app",
  detail_level: "medium",
  output_format: "phases_table",
};

const SUMMARY = "El cliente pidió una app de reservas de amarres llamada Proyecto Faro y después quitó el chat.";

const block = (system: string) => /<resumen_conversacion>\n([\s\S]*?)<\/resumen_conversacion>/.exec(system)?.[1];

test("v5 sin resumen: el bloque <resumen_conversacion> está vacío", () => {
  assert.equal(block(renderEstimationPrompt(BASE, "v5").system), "");
});

test("v5 con resumen: el resumen va literal dentro del bloque, después de <project_metadata>", () => {
  const { system } = renderEstimationPrompt(BASE, "v5", EMPTY_METADATA, SUMMARY);
  assert.equal(block(system), `${SUMMARY}\n`);
  assert.ok(system.indexOf("</project_metadata>") < system.indexOf("<resumen_conversacion>"));
});

test("v5 solo añade al system de v4: el user es el mismo", () => {
  assert.equal(renderEstimationPrompt(BASE, "v5", EMPTY_METADATA, SUMMARY).user, renderEstimationPrompt(BASE, "v4").user);
});

test("el prompt del resumidor lleva el resumen anterior, el texto del cliente y lo esencial de cada estimación", () => {
  const turns = [{ user: "prompt renderizado", result: FAKE_RESULT, transcript: "Proyecto Faro: una app para reservar amarres", anchor: [] }];
  const first = renderConversationSummaryPrompt({ previous: null, turns });
  assert.match(first.user, /<resumen_anterior>\n<\/resumen_anterior>/);
  const { system, user } = renderConversationSummaryPrompt({ previous: SUMMARY, turns });
  for (const text of [
    SUMMARY,
    turns[0]!.transcript,
    FAKE_RESULT.summary,
    `Total: ${FAKE_RESULT.total_hours} horas, ${FAKE_RESULT.total_cost_eur} €`,
    FAKE_RESULT.team,
  ]) {
    assert.ok(user.includes(text), text);
  }
  assert.ok(!user.includes("prompt renderizado"), "el resumidor no ve la plantilla, solo lo que escribió el cliente");
  assert.ok(!user.includes(FAKE_RESULT.phases[0]!.summary), "ni el detalle de las fases");
  for (const text of [system, user]) assert.doesNotMatch(text, /\{\{|\{%|%\}|\}\}/);
});
