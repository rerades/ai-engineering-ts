/**
 * Lo que v8 cambia respecto a v7, todo en el system: ejemplos de referencia de 190 a 1.912 h que no son casos del
 * dataset golden, la duración sacada de las fases y el equipo, y el número de fases que también impone
 * SessionEstimationResult. El user es el de v7.
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { renderEstimationPrompt } from "../../app/prompts/loader.ts";
import { type CriticFeedback, DetailLevel, type EstimationRequest, PHASE_COUNT } from "../../app/schemas.ts";
import { EMPTY_METADATA } from "../../app/sessions.ts";
import { loadDataset } from "../../evals/metrics.ts";

const BASE: EstimationRequest = {
  description: "Una app para que los socios de un club náutico reserven amarres",
  project_type: "mobile_app",
  detail_level: "medium",
  output_format: "phases_table",
};
const FEEDBACK: CriticFeedback = {
  verdict: "needs_iteration",
  issues: [{ category: "unrealistic_estimate", severity: "critical", field_path: "total_cost_eur", description: "Se queda corto", suggested_fix: null }],
  confidence_in_review: 80,
};

/** Los ejemplos de una versión, cada uno con su título ("Ejemplo 1 (data_pipeline)"). No llevan variables: el archivo es lo que se renderiza. */
const examples = (version: string) =>
  readFileSync(new URL(`../../app/prompts/estimation/${version}/examples.j2`, import.meta.url), "utf8")
    .split("### Ejemplo ")
    .slice(1)
    .map((block) => ({ title: `Ejemplo ${block.slice(0, block.indexOf("\n"))}`, text: block }));

const WORD = /[\p{L}\p{N}][\p{L}\p{N}.+#-]*[\p{L}\p{N}]|[\p{L}\p{N}]/gu;
/** En minúsculas y sin la s del plural inglés: "CSVs" y "CSV" son la misma. */
const normalize = (word: string) => {
  const lower = word.toLowerCase();
  return lower.length > 3 && lower.endsWith("s") ? lower.slice(0, -1) : lower;
};
/** Nombres propios, productos y siglas de una transcripción: las palabras con mayúscula que no abren frase. */
const namesIn = (transcript: string) =>
  new Set(
    transcript.split(/[.!?]\s+/).flatMap((sentence) =>
      (sentence.match(WORD) ?? [])
        .slice(1)
        .filter((word) => /\p{Lu}/u.test(word))
        .map(normalize),
    ),
  );

/**
 * Qué casos golden copia cada ejemplo. Las transcripciones están en inglés y los ejemplos en español, así que una
 * palabra corriente en común no dice nada; una traducción o una paráfrasis conserva los nombres, los productos y las
 * siglas. Compartir uno (API, QA) es normal entre proyectos distintos; dos del mismo caso es el mismo proyecto.
 */
function leaks(version: string): string[] {
  const golden = loadDataset().map(({ id, transcript }) => ({ id, names: namesIn(transcript) }));
  return examples(version).flatMap(({ title, text }) => {
    const words = new Set((text.match(WORD) ?? []).map(normalize));
    return golden.filter(({ names }) => [...names].filter((name) => words.has(name)).length >= 2).map(({ id }) => `${title} → ${id}`);
  });
}

test("ningún ejemplo de v8 es un caso del dataset golden; el control: el ejemplo de ventas de v7 es case-004 (CSV por SFTP)", () => {
  assert.deepEqual(leaks("v7"), ["Ejemplo 1 (data_pipeline) → case-004-data-pipeline-etl"]);
  assert.deepEqual(leaks("v8"), []);
});

test("v8: los ejemplos van de menos de 300 h a más de 1.000, y cada uno cuadra: horas, 50 €/h, semanas por fase y duración", () => {
  const totals = examples("v8").map(({ title, text }) => {
    const phases = [...text.matchAll(/^(\d+)\. .*: (\d+) horas \(([\d.]+) €\), (\d+) personas?, (\d+) semanas?(?:, a la vez que la (\d+))?$/gm)].map(
      ([, n, hours, cost, people, weeks, parallelTo]) => ({
        n: Number(n),
        hours: Number(hours),
        cost: Number(cost!.replaceAll(".", "")),
        people: Number(people),
        weeks: Number(weeks),
        parallelTo,
      }),
    );
    assert.equal(phases.length, text.match(/^\d+\. /gm)?.length, `${title}: cada fase con horas, personas y semanas`);
    // Dos fases a la vez cuentan una vez, la más larga: cada fase suma en la de su grupo.
    const groups = new Map<number, number>();
    for (const { n, hours, cost, people, weeks, parallelTo } of phases) {
      assert.equal(cost, hours * 50, `${title}, fase ${n}: coste`);
      assert.equal(weeks, Math.ceil(hours / (people * 32)), `${title}, fase ${n}: semanas`);
      const group = parallelTo ? Number(parallelTo) : n;
      groups.set(group, Math.max(groups.get(group) ?? 0, weeks));
    }
    const hours = phases.reduce((sum, phase) => sum + phase.hours, 0);
    const [, totalHours, totalCost] = /Total estimado: ([\d.]+) horas \(([\d.]+) €\)/.exec(text)!.map((value) => Number(value.replaceAll(".", "")));
    assert.deepEqual([totalHours, totalCost], [hours, hours * 50], `${title}: totales`);
    assert.equal(
      Number(/Duración estimada: (\d+) semanas/.exec(text)![1]),
      [...groups.values()].reduce((sum, weeks) => sum + weeks, 0),
      `${title}: duración`,
    );
    return hours;
  });
  assert.ok(Math.min(...totals) < 300 && Math.max(...totals) > 1000, totals.join(", "));
});

test("v8: el system pide para cada nivel de detalle el mismo número de fases que impone SessionEstimationResult", () => {
  for (const detail_level of DetailLevel.options) {
    const [min, max] = PHASE_COUNT[detail_level];
    assert.match(renderEstimationPrompt({ ...BASE, detail_level }, "v8").system, new RegExp(`entre ${min} y ${max} fases`), detail_level);
  }
});

test("v8 solo cambia el system: el user, con feedback del Critic y sin él, es el de v7", () => {
  for (const feedback of [null, FEEDBACK]) {
    const [v7, v8] = ["v7", "v8"].map((version) => renderEstimationPrompt(BASE, version, EMPTY_METADATA, null, "default", feedback));
    assert.equal(v8!.user, v7!.user);
    assert.notEqual(v8!.system, v7!.system);
  }
});
