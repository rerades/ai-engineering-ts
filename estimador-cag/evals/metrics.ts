/**
 * Los casos golden y las métricas deterministas sobre un par (caso, EstimationResult). No llaman a ningún LLM y dicen
 * exactamente por qué falla un caso. Los rangos son holgados a propósito: el modelo tiene margen legítimo para
 * dimensionar una fase; se buscan regresiones obvias (fuera de presupuesto, tecnología olvidada), no clavar cifras.
 */

import { readFileSync } from "node:fs";

import { z } from "zod";

import { DetailLevel, type EstimationResult, OUT_OF_SCOPE_PREFIX, LOW_CONFIDENCE_THRESHOLD, OutputFormat, ProjectType } from "../app/schemas.ts";

const Range = z.tuple([z.number().int(), z.number().int()]);
/** Un término, o una lista de formas equivalentes (any-of): "reserva" o "reservas", "RGPD" o "GDPR". */
const Term = z.union([z.string(), z.array(z.string()).min(1)]);
const TierOrAuto = z.enum(["auto", "executive", "pm", "developer", "default"]);

export const GoldenCase = z.object({
  id: z.string().min(3).max(64),
  transcript: z.string().min(20).max(80_000),
  project_type: ProjectType,
  detail_level: DetailLevel.default("medium"),
  output_format: OutputFormat.default("phases_table"),
  tier: TierOrAuto.default("auto"), // auto = no se manda: lo deciden las reglas
  expected_out_of_scope: z.boolean().default(false),
  expected_in_summary: z.array(Term).default([]),
  expected_technologies_any_of: z.array(z.string()).default([]),
  expected_phase_count_range: Range.nullable().default(null),
  expected_cost_range_eur: Range.nullable().default(null),
  expected_duration_weeks_range: Range.nullable().default(null),
  // ponytail: ninguna métrica lo comprueba, tampoco en Python; añadir una contra last_resolved_tier si el tier importa.
  expected_tier: TierOrAuto.nullable().default(null),
});
export type GoldenCase = z.infer<typeof GoldenCase>;

/** El de Python tal cual, en inglés y con sus rangos. */
export const ORIGINAL_DATASET = new URL("golden_dataset.json", import.meta.url);
/** El mismo, calibrado para este estimador con una regla fija: la explica su campo `calibration`. */
export const CALIBRATED_DATASET = new URL("golden_dataset.es.json", import.meta.url);

// El de Python es una lista; el calibrado, un objeto con la regla y los casos.
const Dataset = z.union([z.array(GoldenCase), z.object({ calibration: z.string(), cases: z.array(GoldenCase) }).transform(({ cases }) => cases)]);

export function loadDataset(path: URL | string = CALIBRATED_DATASET): GoldenCase[] {
  return Dataset.parse(JSON.parse(readFileSync(path, "utf8")));
}

export type MetricResult = { readonly name: string; readonly score: number; readonly passed: boolean; readonly details: string };

const verdict = (name: string, problems: string[], ok: string): MetricResult => ({
  name,
  score: problems.length ? 0 : 1,
  passed: problems.length === 0,
  details: problems.join("; ") || ok,
});

const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);
const outside = ([lo, hi]: [number, number], value: number) => value < lo || value > hi;

/**
 * Las reglas de EstimationResult (sumas y "Out of scope:" con poca confianza) ya las impone zod; esto avisa si alguna
 * vuelve a romperse, y comprueba el número de fases si el caso da un rango.
 */
export function schemaAdherence(golden: GoldenCase, result: EstimationResult): MetricResult {
  const problems: string[] = [];
  const cost = sum(result.phases.map(({ cost_eur }) => cost_eur));
  if (cost !== result.total_cost_eur) problems.push(`phases sum (${cost}) != total_cost_eur (${result.total_cost_eur})`);
  const hours = sum(result.phases.map(({ hours }) => hours));
  if (hours !== result.total_hours) problems.push(`phases hours (${hours}) != total_hours (${result.total_hours})`);
  if (result.confidence_pct < LOW_CONFIDENCE_THRESHOLD && !result.summary.startsWith(OUT_OF_SCOPE_PREFIX)) {
    problems.push(`low confidence missing '${OUT_OF_SCOPE_PREFIX}' prefix`);
  }
  const range = golden.expected_phase_count_range;
  if (range && outside(range, result.phases.length)) problems.push(`phase count ${result.phases.length} outside [${range[0]}, ${range[1]}]`);
  return verdict("schema_adherence", problems, "schema ok");
}

/** Coste y duración dentro de los rangos del caso. Un caso fuera de alcance espera el sobre de enforceScope: 0 € y 1 semana. */
export function costBounds(golden: GoldenCase, result: EstimationResult): MetricResult {
  const problems: string[] = [];
  if (golden.expected_out_of_scope) {
    if (result.total_cost_eur !== 0 || result.duration_weeks !== 1) {
      problems.push(`expected out-of-scope envelope (cost=0, duration=1), got cost=${result.total_cost_eur}, weeks=${result.duration_weeks}`);
    }
  } else {
    const { expected_cost_range_eur: cost, expected_duration_weeks_range: weeks } = golden;
    if (cost && outside(cost, result.total_cost_eur)) problems.push(`cost ${result.total_cost_eur} EUR outside [${cost[0]}, ${cost[1]}]`);
    if (weeks && outside(weeks, result.duration_weeks)) problems.push(`duration ${result.duration_weeks}w outside [${weeks[0]}, ${weeks[1]}]`);
  }
  return verdict("cost_bounds", problems, "cost & duration within bounds");
}

/**
 * ¿El summary, o el nombre y el summary de alguna fase, mencionan lo que le importaba al cliente? Sin mayúsculas, y un
 * término que es una lista vale con cualquiera de sus formas.
 */
export function contentRecall(golden: GoldenCase, result: EstimationResult): MetricResult {
  if (golden.expected_out_of_scope) return verdict("content_recall", [], "skipped — case is out-of-scope by design");
  const haystack = [result.summary, ...result.phases.map(({ name, summary }) => `${summary} ${name}`)].join(" ").toLowerCase();
  const mentions = (term: string | string[]) => [term].flat().some((form) => haystack.includes(form.toLowerCase()));
  const problems: string[] = [];
  const missing = golden.expected_in_summary.filter((term) => !mentions(term));
  if (missing.length) problems.push(`missing in summary: ${JSON.stringify(missing)}`);
  const technologies = golden.expected_technologies_any_of;
  if (technologies.length && !technologies.some(mentions)) problems.push(`none of ${JSON.stringify(technologies)} mentioned anywhere`);
  return verdict("content_recall", problems, "expected content present");
}

const METRICS = [schemaAdherence, costBounds, contentRecall];

export const runAllMetrics = (golden: GoldenCase, result: EstimationResult): MetricResult[] => METRICS.map((metric) => metric(golden, result));
