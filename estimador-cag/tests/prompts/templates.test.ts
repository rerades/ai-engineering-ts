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
  v1: "ae34fb99072874d3efa4c1842b8dbe8cc06390773d91002ec174bcf9f628b152",
  v2: "4f45d8303bb6a51f4d92fda617217bbce7d5026d76ef41fb61bb6a7dbb0dd145",
  v3: "9e8a608822571653b88c7e6a9baa718f8b8e6950f3412fa9e197fd2430bc7e43",
  v4: "af414359c99a98830468cbf876d9a12001713f525165f6dd0678335ca4496b73",
  v5: "e3b5b168d14ce394a0749affa0ca43a41056cb0b497676459558d161ea7bbbd9",
  v6: "28d073320a4403458e911b6af3e005842eb261535f9f4dc9227b19b0dd84bd15",
  // La misma que v6: la huella renderiza sin feedback del Critic. El bloque <critic_feedback> lo congela estimation-v7.test.ts.
  v7: "28d073320a4403458e911b6af3e005842eb261535f9f4dc9227b19b0dd84bd15",
  v8: "6997655136da4ca6c216dce025a558f8a2a8fc8794ead2b06ce213252d3937bd",
};

const BASE: EstimationRequest = {
  description: "Una academia de idiomas quiere una web para matricular alumnos y cobrar online",
  project_type: "web_saas",
  detail_level: "medium",
  output_format: "line_items",
};

const REFERENCE_PROJECTS = [
  { name: "Web de autoescuela", hours: 180, summary: "Matrícula y pago online" },
  { name: "Portal de gimnasio", hours: 140, summary: "Reservas de clases y cuotas" },
];

// Todo lo que puede mandar el formulario (4 × 3 × 3 = 36 combinaciones), más una con proyectos de referencia
// para que el {% for %} también entre en la huella.
const ALL_REQUESTS: EstimationRequest[] = [
  ...ProjectType.options.flatMap((project_type) =>
    DetailLevel.options.flatMap((detail_level) => OutputFormat.options.map((output_format) => ({ ...BASE, project_type, detail_level, output_format }))),
  ),
  { ...BASE, reference_projects: REFERENCE_PROJECTS },
];

const fingerprint = (version: string) =>
  createHash("sha256")
    .update(JSON.stringify(ALL_REQUESTS.map((request) => renderEstimationPrompt(request, version)).map(({ system, user }) => [system, user])))
    .digest("hex");

test("hay al menos una versión y la de por defecto existe", () => {
  assert.ok(VERSIONS.includes(DEFAULT_PROMPT_VERSION), `versiones: ${VERSIONS.join(", ")}`);
});

for (const version of VERSIONS) {
  test(`${version}: renderiza todas las combinaciones sin restos de sintaxis de plantilla`, () => {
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

  test(`${version}: los proyectos de referencia van dentro de <proyectos_referencia>, y sin ellos no hay bloque`, () => {
    const block = /<proyectos_referencia>\n([\s\S]*)\n<\/proyectos_referencia>/.exec(
      renderEstimationPrompt({ ...BASE, reference_projects: REFERENCE_PROJECTS }, version).user,
    );
    assert.deepEqual(
      block?.[1]?.split("\n"),
      REFERENCE_PROJECTS.map(({ name, hours, summary }) => `- ${name} (${hours} horas): ${summary}`),
    );
    const plain = renderEstimationPrompt(BASE, version).user;
    assert.doesNotMatch(plain, /proyectos_referencia/);
    for (const reference_projects of [null, []]) {
      assert.equal(renderEstimationPrompt({ ...BASE, reference_projects }, version).user, plain, JSON.stringify(reference_projects));
    }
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

test("cada render emite prompt_rendered con la versión y un hash del contenido", (t) => {
  const lines: string[] = [];
  t.mock.method(process.stdout, "write", (line: string) => lines.push(line) > 0);
  const v1 = renderEstimationPrompt(BASE, "v1");
  const again = renderEstimationPrompt(BASE, "v1");
  const v2 = renderEstimationPrompt(BASE, "v2");
  t.mock.restoreAll();

  assert.equal(again.hash, v1.hash, "mismo contenido, mismo hash");
  assert.notEqual(v2.hash, v1.hash, "otro contenido, otro hash");
  const events = lines.map((line) => JSON.parse(line));
  assert.deepEqual(
    events.map(({ event, prompt_version, prompt_hash }) => ({ event, prompt_version, prompt_hash })),
    [v1, again, v2].map(({ version, hash }) => ({ event: "prompt_rendered", prompt_version: version, prompt_hash: hash })),
  );
});
