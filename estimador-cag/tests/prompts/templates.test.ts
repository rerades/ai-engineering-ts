/**
 * Tests de plantilla: comprueban que cada versión renderiza bien con todo lo que el formulario puede
 * mandar. No dicen nada de si el modelo sigue las instrucciones; eso se mide con evals contra el LLM.
 */

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readdir } from "node:fs/promises";
import { test } from "node:test";

import { DEFAULT_PROMPT_VERSION, renderEstimationPrompt } from "../../app/prompts/loader.ts";
import { DetailLevel, type EstimationRequest, OutputFormat, ProjectType } from "../../app/schemas.ts";

const VERSIONS = (await readdir(new URL("../../app/prompts/estimation/", import.meta.url))).sort();

// Una versión publicada no se edita, se copia a la siguiente: sus logs y respuestas dicen "v1" y tienen
// que seguir significando el mismo prompt. Al publicar una versión nueva, añade aquí su huella.
const PUBLISHED: Record<string, string> = {
  v1: "ef1f5f192671ed5369e0f9968dfdbaaed5ba7eaf0b86ecfd4fed9e4ad32d4d57",
};

const BASE: EstimationRequest = {
  description: "Una academia de idiomas quiere una web para matricular alumnos y cobrar online",
  project_type: "web_saas",
  detail_level: "medium",
  output_format: "line_items",
};

// Todo lo que puede mandar el formulario: 4 × 3 × 3 = 36 combinaciones.
const ALL_REQUESTS: EstimationRequest[] = ProjectType.options.flatMap((project_type) =>
  DetailLevel.options.flatMap((detail_level) => OutputFormat.options.map((output_format) => ({ ...BASE, project_type, detail_level, output_format }))),
);

const fingerprint = (version: string) =>
  createHash("sha256")
    .update(JSON.stringify(ALL_REQUESTS.map((request) => renderEstimationPrompt(request, version))))
    .digest("hex");

test("hay al menos una versión y la de por defecto existe", () => {
  assert.ok(VERSIONS.includes(DEFAULT_PROMPT_VERSION), `versiones: ${VERSIONS.join(", ")}`);
});

for (const version of VERSIONS) {
  test(`${version}: renderiza las 36 combinaciones sin restos de sintaxis de plantilla`, () => {
    for (const request of ALL_REQUESTS) {
      const { system, user } = renderEstimationPrompt(request, version);
      for (const text of [system, user]) {
        assert.ok(text.length > 0);
        assert.doesNotMatch(text, /\{\{|\{%|%\}|\}\}/, JSON.stringify(request));
      }
    }
  });

  // throwOnUndefined no salta en {% if %}: una rama que compara con un nombre o un valor mal escrito
  // no se ejecuta nunca. Cada valor tiene que dar un prompt distinto del de los demás y del de un valor sin rama.
  test(`${version}: cada valor de cada campo tiene su propia rama`, () => {
    const fields = [
      ["output_format", OutputFormat.options, "system"],
      ["detail_level", DetailLevel.options, "system"],
      ["project_type", ProjectType.options, "user"],
    ] as const;
    for (const [field, values, part] of fields) {
      const render = (value: string) => renderEstimationPrompt({ ...BASE, [field]: value } as EstimationRequest, version)[part];
      let withoutBranch: string | undefined;
      try {
        withoutBranch = render("sin_rama");
      } catch {
        // Buscar una clave que falta en un diccionario ({{ dict[x] }}) ya lanza: mejor todavía.
      }
      const rendered = values.map(render);
      assert.equal(new Set(rendered).size, values.length, `${field}: dos valores dan el mismo ${part}`);
      assert.ok(withoutBranch === undefined || !rendered.includes(withoutBranch), `${field}: algún valor no tiene su propia rama en ${part}`);
    }
  });

  test(`${version}: la descripción llega literal, sin escapar`, () => {
    const description = `Web con <form> & "comillas" y 'apóstrofos' que no deben escaparse`;
    assert.ok(renderEstimationPrompt({ ...BASE, description }, version).user.includes(description));
  });

  test(`${version}: una variable que falta es un error, no un hueco (StrictUndefined)`, () => {
    const { description: _, ...withoutDescription } = BASE;
    assert.throws(() => renderEstimationPrompt(withoutDescription as EstimationRequest, version), /undefined/);
  });
}

test("una versión que no existe es un error", () => {
  assert.throws(() => renderEstimationPrompt(BASE, "v999"), /template not found/);
});

test("las versiones publicadas no han cambiado", () => {
  assert.ok(DEFAULT_PROMPT_VERSION in PUBLISHED, "la versión por defecto tiene que estar publicada");
  for (const [version, expected] of Object.entries(PUBLISHED)) {
    assert.equal(fingerprint(version), expected, `${version} está publicada: copia la carpeta a la versión siguiente y cambia esa`);
  }
});
