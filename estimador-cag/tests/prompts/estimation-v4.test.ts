/**
 * Lo que v4 cambia respecto a v3: el system lleva el bloque <project_metadata> con los hechos de la sesión
 * y explica que la estimación es conversacional. Sin metadatos (fuera de una sesión) el bloque va vacío.
 */

import assert from "node:assert/strict";
import { test } from "node:test";

import { renderEstimationPrompt, renderMetadataExtractionPrompt } from "../../app/prompts/loader.ts";
import type { EstimationRequest } from "../../app/schemas.ts";
import { EMPTY_METADATA } from "../../app/sessions.ts";
import { FAKE_RESULT } from "../fake-provider.ts";

const BASE: EstimationRequest = {
  description: "Una app para que los socios de un club náutico reserven amarres",
  project_type: "mobile_app",
  detail_level: "medium",
  output_format: "phases_table",
};

const METADATA = {
  project_name: "Proyecto Faro",
  assumed_team_size: 3,
  mentioned_technologies: ["React Native", "Firebase"],
  agreed_scope: "Reservas de amarres con pago online",
};

const block = (system: string) => /<project_metadata>\n([\s\S]*?)<\/project_metadata>/.exec(system)?.[1];

test("v4 sin metadatos: el bloque <project_metadata> está vacío", () => {
  assert.equal(block(renderEstimationPrompt(BASE, "v4").system), "");
});

test("v4 con metadatos: una línea por hecho conocido, y solo los conocidos", () => {
  assert.deepEqual(
    block(renderEstimationPrompt(BASE, "v4", METADATA).system)
      ?.trim()
      .split("\n"),
    [
      "- Nombre del proyecto: Proyecto Faro",
      "- Tamaño del equipo supuesto: 3 personas",
      "- Tecnologías mencionadas: React Native, Firebase",
      "- Alcance acordado: Reservas de amarres con pago online",
    ],
  );
  const partial = renderEstimationPrompt(BASE, "v4", { ...EMPTY_METADATA, project_name: "Proyecto Faro" }).system;
  assert.equal(block(partial), "- Nombre del proyecto: Proyecto Faro\n");
});

test("v4 solo cambia el system: el user es el de v3", () => {
  assert.equal(renderEstimationPrompt(BASE, "v4", METADATA).user, renderEstimationPrompt(BASE, "v3").user);
});

test("el prompt del extractor lleva los hechos anteriores, el texto del cliente y la estimación", () => {
  const empty = renderMetadataExtractionPrompt({ previous: EMPTY_METADATA, transcript: BASE.description, result: FAKE_RESULT });
  assert.match(empty.user, /<metadatos_anteriores>\n<\/metadatos_anteriores>/);
  const { system, user } = renderMetadataExtractionPrompt({ previous: METADATA, transcript: BASE.description, result: FAKE_RESULT });
  for (const text of [
    "project_name: Proyecto Faro",
    "mentioned_technologies: React Native, Firebase",
    BASE.description,
    FAKE_RESULT.summary,
    FAKE_RESULT.team,
  ]) {
    assert.ok(user.includes(text), text);
  }
  for (const text of [system, user]) assert.doesNotMatch(text, /\{\{|\{%|%\}|\}\}/);
});
