/** Las métricas del stress test, sus emparejadores de hechos, los escenarios y los adjuntos sintéticos. */

import assert from "node:assert/strict";
import { test } from "node:test";

import { appendAttachments, extractText } from "../app/attachments.ts";
import { parseSettings } from "../app/config.ts";
import { detectAnchors, EMPTY_METADATA } from "../app/sessions.ts";
import { ATTACHMENT_KB, attachmentText, handPdf, NEEDLES } from "../evals/stress/fixtures/build-pdfs.ts";
import {
  budgetShiftMetric,
  costBudgetMetric,
  type Fact,
  factFound,
  latencyBudgetMetric,
  memoryDriftMetric,
  normalizeText,
  probeRecallMetric,
} from "../evals/stress/metrics.ts";
import { activeFacts, PROBE, SCENARIOS, staleFacts } from "../evals/stress/scenarios.ts";
import { FAKE_RESULT } from "./fake-provider.ts";

const fact = (...forms: string[]): Fact => ({ id: "f", forms, from_turn: 1 });

test("latency_budget: pasa por debajo y justo en el presupuesto, falla por encima", () => {
  const metric = latencyBudgetMetric(4000);
  assert.equal(metric({ latency_ms: 1200 }).score, 1);
  assert.equal(metric({ latency_ms: 4000 }).passed, true, "el límite es inclusivo");
  assert.deepEqual([metric({ latency_ms: 4001 }).score, metric({ latency_ms: 4001 }).passed], [0, false]);
});

test("cost_budget: pasa en el presupuesto, falla por encima, y un coste incompleto no pasa nunca", () => {
  const metric = costBudgetMetric(0.01);
  assert.equal(metric({ cost_usd: 0.004, cost_complete: true }).passed, true);
  assert.equal(metric({ cost_usd: 0.01, cost_complete: true }).passed, true, "el límite es inclusivo");
  assert.equal(metric({ cost_usd: 0.0101, cost_complete: true }).passed, false);
  assert.equal(metric({ cost_usd: 0, cost_complete: false }).passed, false, "sin el coste de alguna llamada no se puede afirmar");
});

test("los presupuestos no tienen valor por defecto y no admiten ceros ni negativos", () => {
  for (const bad of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.throws(() => latencyBudgetMetric(bad), RangeError);
    assert.throws(() => costBudgetMetric(bad), RangeError);
    assert.throws(() => budgetShiftMetric(bad), RangeError);
  }
});

test("el emparejador normalizado iguala importes, tildes y mayúsculas; el exacto solo mayúsculas", () => {
  const forms = ["30k€", "30.000 EUR", "30000 euros", "30 mil euros", "30.000 €"];
  assert.equal(new Set(forms.map(normalizeText)).size, 1, `todas iguales: ${forms.map(normalizeText).join(" / ")}`);
  const budget = fact("30.000 €");
  assert.equal(factFound(budget, "El presupuesto es de 30k€", "normalized"), true);
  assert.equal(factFound(budget, "El presupuesto es de 30k€", "exact"), false);
  assert.equal(factFound(budget, "Presupuesto: 30.000 €.", "exact"), true);
  assert.equal(factFound(fact("geolocalización"), "GEOLOCALIZACION al abrir el parte", "normalized"), true);
  assert.equal(factFound(fact("geolocalización"), "GEOLOCALIZACION al abrir el parte", "exact"), false);
});

test("un hecho cuenta como palabra entera: PIN no está en pintura, ni 30.000 € en 130.000 €", () => {
  for (const matcher of ["exact", "normalized"] as const) {
    assert.equal(factFound(fact("PIN"), "pintura y pintores", matcher), false);
    assert.equal(factFound(fact("PIN"), "entrar con un PIN de cuatro cifras", matcher), true);
    assert.equal(factFound(fact("30.000 €"), "un total de 130.000 €", matcher), false);
  }
});

test("memory_drift: encuentra el hecho donde se guardó, no donde no se mira, y falla si no está", () => {
  const snapshot = {
    summary: "El cliente quiere exportar a CSV.",
    anchors: ["el presupuesto está aprobado: 30.000 €"],
    metadata: { ...EMPTY_METADATA, project_name: "Proyecto Andamio" },
  };
  const matcher = "normalized" as const;
  assert.equal(memoryDriftMetric(fact("Andamio"), { matcher })(snapshot).score, 1);
  assert.match(memoryDriftMetric(fact("30k€"), { matcher })(snapshot).details, /anchors/);
  assert.equal(memoryDriftMetric(fact("CSV"), { where: ["metadata", "anchors"], matcher })(snapshot).score, 0, "solo está en el resumen");
  assert.equal(memoryDriftMetric(fact("Flutter"), { matcher })(snapshot).score, 0);
  assert.equal(memoryDriftMetric(fact("Andamio"), { matcher })({ summary: null, anchors: [], metadata: EMPTY_METADATA }).score, 0, "sesión vacía");
});

test("probe_recall: la fracción de hechos en la respuesta, incluidas las cifras de la estimación", () => {
  const estimate = { ...FAKE_RESULT, summary: "Web corporativa Red Vecinal con blog." };
  assert.equal(probeRecallMetric([fact("Red Vecinal"), fact("blog")], "exact")(estimate).score, 1);
  const half = probeRecallMetric([fact("Red Vecinal"), { ...fact("Bizum"), id: "bizum" }], "exact")(estimate);
  assert.deepEqual([half.score, half.passed, half.details], [0.5, false, "faltan: bizum"]);
  assert.equal(probeRecallMetric([fact("80.000 €")], "normalized")(estimate).score, 0);
  assert.equal(probeRecallMetric([fact("4.000 €")], "normalized")(estimate).score, 1, "total_cost_eur 4000 cuenta como 4.000 €");
  assert.equal(probeRecallMetric([], "exact")(estimate).passed, true, "sin hechos no hay nada que fallar");
});

test("budget_shift: pasa si el coste se acerca al presupuesto nuevo; quedarse igual o alejarse no", () => {
  const metric = budgetShiftMetric(80_000);
  assert.equal(metric(30_000, 72_000).passed, true);
  assert.equal(metric(30_000, 30_000).passed, false, "no se movió");
  assert.equal(metric(30_000, 20_000).passed, false, "se alejó");
});

test("cada turno de los escenarios dispara exactamente las anclas que declara, también en la regex real", () => {
  for (const { id, turns } of SCENARIOS) {
    assert.equal(turns.length, 20, id);
    turns.forEach(({ transcript, anchors }, index) => {
      assert.deepEqual(detectAnchors(transcript), anchors, `${id} turno ${index + 1}`);
      assert.ok(transcript.length >= 20 && transcript.length <= 20_000, `${id} turno ${index + 1}: longitud del formulario`);
    });
  }
  assert.deepEqual(detectAnchors(PROBE), []);
  const budgetTurns = (id: string) => [2, 7].map((i) => SCENARIOS.find((s) => s.id === id)?.turns[i]?.anchors);
  assert.deepEqual(budgetTurns("contradiction-anchored"), [["budget_locked"], ["budget_locked"]]);
  assert.deepEqual(budgetTurns("contradiction-plain"), [[], []]);
});

test("el fact-tracker: un hecho sustituido deja de estar vigente en su turno y pasa a obsoleto", () => {
  const pivot = SCENARIOS.find(({ id }) => id === "pivot")!;
  const ids = (facts: Fact[]) => facts.map(({ id }) => id);
  assert.ok(ids(activeFacts(pivot, 4)).includes("react_native"));
  assert.ok(!ids(activeFacts(pivot, 5)).includes("react_native"));
  assert.ok(ids(activeFacts(pivot, 5)).includes("flutter"));
  assert.deepEqual(ids(staleFacts(pivot, 5)), ["react_native"]);
  assert.deepEqual(ids(activeFacts(pivot, 1)), ["project_name", "react_native", "mongodb"]);
});

test("sin tope, las agujas de cada adjunto sobreviven a la extracción real del PDF", async () => {
  for (const kb of ATTACHMENT_KB) {
    const { text, needles } = attachmentText(kb);
    assert.ok(text.length >= kb * 1024, `${kb} KB`);
    const extracted = await extractText(`attach_${kb}kb.pdf`, new Uint8Array(handPdf(text)), Number.MAX_SAFE_INTEGER);
    assert.equal(extracted.replace(/\s+/g, " "), text.replace(/\s+/g, " "), `${kb} KB: el texto extraído es el que se escribió`);
    for (const needle of needles) assert.ok(factFound(needle, extracted, "exact"), `${kb} KB: ${needle.id}`);
  }
});

test("control negativo: la aguja pasado el carácter 20.000 puntúa 0 tras el corte real de MAX_ATTACHMENT_CHARS; la del 10 %, 1", async () => {
  const { maxAttachmentChars } = parseSettings({ OPENAI_API_KEY: "fake" });
  const { text, needles } = attachmentText(100);
  const attachment = await extractText("attach_100kb.pdf", new Uint8Array(handPdf(text)), maxAttachmentChars);
  // Lo que llega al prompt y, después, a lo que guarda la sesión: aquí, como si todo pasara al resumen.
  const snapshot = {
    summary: appendAttachments("Transcripción corta", [{ filename: "attach_100kb.pdf", text: attachment }]),
    anchors: [],
    metadata: EMPTY_METADATA,
  };
  const byId = (id: string) => needles.find((needle) => needle.id === id)!;
  assert.equal(memoryDriftMetric(byId("needle_past_cap"), { matcher: "exact" })(snapshot).score, 0);
  assert.equal(memoryDriftMetric(byId("needle_10"), { matcher: "exact" })(snapshot).score, 1);
  assert.equal(NEEDLES.length, 4);
});
