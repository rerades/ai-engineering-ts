/** evals/stress de punta a punta con el proveedor de --dry-run: run.ts → CSV + JSONL → report.ts. Nunca llama a un LLM. */

import assert from "node:assert/strict";
import { test } from "node:test";

import { TurnObserved } from "../app/observe.ts";
import { buildReport, parseCsv } from "../evals/stress/report.ts";
import { COLUMNS, inProcess, parseCli, plan, runStress, toCsv, toJsonl } from "../evals/stress/run.ts";
import { SCENARIOS } from "../evals/stress/scenarios.ts";

const byId = (...ids: string[]) => SCENARIOS.filter(({ id }) => ids.includes(id));
const OPTIONS = {
  scenarios: byId("growing", "contradiction-anchored"),
  lengths: [1, 3],
  attachmentSizes: [0, 5] as const,
  repeats: 1,
  bursts: [2],
  seed: 7,
  matcher: "normalized" as const,
  latencyBudgetMs: 10_000,
  costBudgetUsd: 1,
};

// Los escalares de TurnObserved que el CSV lleva tal cual (los 13 del ejercicio y los añadidos).
const OBSERVED = Object.keys(TurnObserved.shape).filter((key) => !["calls", "cost_by_role", "error"].includes(key));

test("un dry-run deja una fila por turno con todo turn_observed, un JSONL con cada llamada y un REPORT.md", async () => {
  const report = await runStress({ ...OPTIONS, request: inProcess(true) });
  // 2 escenarios × 2 tamaños × (N + la sonda, con N = 1 y 3) + una ráfaga de 2.
  assert.equal(report.rows.length, 2 * 2 * (2 + 4) + 2);
  assert.equal(report.aborted, null);

  const rows = parseCsv(toCsv(report.rows));
  assert.equal(rows.length, report.rows.length);
  assert.deepEqual(Object.keys(rows[0] ?? {}), [...COLUMNS]);
  for (const row of rows) {
    assert.equal(row.http_status, "200");
    for (const column of OBSERVED) assert.notEqual(row[column], "", `${column} vacío en ${row.session_id}#${row.turn_index}`);
    assert.notEqual(row.latency_budget, "");
    assert.notEqual(row.cost_budget, "");
  }
  assert.equal(
    report.calls.length,
    rows.reduce((total, row) => total + Number(row.calls_per_turn), 0),
    "el JSONL tiene las llamadas de todas las filas",
  );
  assert.equal(toJsonl(report.calls).trim().split("\n").length, report.calls.length);

  // Control positivo: el nombre del proyecto del turno 1 está guardado al llegar la sonda de N = 1.
  const positive = rows.filter((row) => row.scenario === "growing" && row.n_turns === "1" && row.is_probe === "true");
  assert.equal(positive.length, 2);
  for (const row of positive) assert.equal(row.stored_recall, "1");
  // El turno 1 con adjunto puntúa las agujas; sin adjunto, no hay columna.
  for (const row of rows.filter((row) => row.unit === "session" && row.turn_index === "1")) {
    assert.equal(row.needle_recall !== "", row.attachment_kb === "5", `${row.scenario} ${row.attachment_kb} KB`);
  }

  const markdown = buildReport({ rows, calls: report.calls, predictions: "| id | predicción |\n| --- | --- |\n| P1 | el coste se duplica |\n" });
  assert.match(markdown, /DRY-RUN/);
  for (const section of [
    "Resumen por escenario y adjunto",
    "Curva 1",
    "Curva 2",
    "Curva 3",
    "Ráfagas",
    "Codos",
    "Cuántas repeticiones",
    "Conciliación de costes",
  ]) {
    assert.ok(markdown.includes(`## ${section}`), section);
  }
  assert.match(markdown, /\| P1 \| el coste se duplica \|/);
  assert.match(markdown, /^TODO: escribe READING\.md/m, "sin READING.md, la lectura queda por escribir");
  const withReading = buildReport({ rows, calls: report.calls, predictions: null, reading: "## Lectura\n\nEl CAG rompe en el turno 12.\n" });
  assert.match(withReading, /## Lectura\n\nEl CAG rompe en el turno 12\./, "READING.md entra tal cual al final");
  assert.doesNotMatch(withReading, /TODO: escribe READING/);
  const summaryRows = markdown.split("## Resumen por escenario y adjunto")[1]?.split("\n\n")[1]?.split("\n").length;
  assert.equal(summaryRows, 2 + 4, "cabecera, separador y una fila por escenario × adjunto");
});

test("--max-usd corta el run en cuanto el coste informado llega al tope, y sin --dry-run es obligatorio", async () => {
  const report = await runStress({ ...OPTIONS, request: inProcess(true), maxUsd: 0.002 });
  assert.match(report.aborted ?? "", /max-usd/);
  assert.ok(report.spentUsd >= 0.002);
  assert.ok(report.rows.length < 26);
  assert.throws(() => parseCli([]), /--max-usd es obligatorio/);
  assert.equal(parseCli(["--dry-run"]).options.maxUsd, undefined);
});

test("el orden del plan es aleatorio pero reproducible con la semilla", () => {
  const order = (seed: number) =>
    plan({ ...OPTIONS, seed }).map((unit) => (unit.kind === "session" ? `${unit.scenario.id}/${unit.n}/${unit.kb}` : `burst/${unit.concurrency}`));
  assert.deepEqual(order(7), order(7));
  assert.notDeepEqual(order(7), order(8));
});
