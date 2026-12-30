/**
 * Lanza los casos golden contra los turnos de sesión y puntúa cada respuesta con las métricas de metrics.ts. Cada
 * caso es el primer turno de una sesión nueva, para que no se contaminen entre sí.
 *
 * Por defecto va en proceso: createApp con el proveedor de .env, sin Redis ni caché semántica (un eval que sale de
 * la caché no mide el modelo). --http BASE manda las peticiones a un servidor ya arrancado, con sus cachés.
 *
 *   pnpm eval                                        # actor, los 16 casos del dataset calibrado
 *   pnpm eval --original                             # el dataset de Python, sin calibrar
 *   pnpm eval --mode acb --limit 5 --output /tmp/acb.json
 *   pnpm eval --http http://localhost:8000
 *   pnpm eval --llm-judge                            # añade llm_judge (CRITIC_MODEL, o --judge-model)
 *
 * Sale con 0 solo si todos los casos pasan todas las métricas.
 */

import { writeFileSync } from "node:fs";
import { parseArgs } from "node:util";

import { z } from "zod";

import { getSettings } from "../app/config.ts";
import { openAIModeration } from "../app/guardrails/input.ts";
import { NOT_ESTIMATED_PHASE } from "../app/guardrails/output.ts";
import { createApp } from "../app/main.ts";
import { BossDecision, EstimationResult } from "../app/schemas.ts";
import { createEstimator } from "../app/services/llm-service.ts";
import { createProvider } from "../app/services/providers.ts";
import { type Judge, llmJudge } from "./judge.ts";
import { CALIBRATED_DATASET, type GoldenCase, loadDataset, type MetricResult, ORIGINAL_DATASET, runAllMetrics } from "./metrics.ts";

export const Mode = z.enum(["actor", "acb"]);
export type Mode = z.infer<typeof Mode>;
/** Como fetch, pero con la ruta: app.request en proceso, fetch contra --http. */
export type Request = (path: string, init?: RequestInit) => Promise<Response>;

export type Row =
  | {
      readonly id: string;
      readonly latency_ms: number;
      readonly passed: boolean;
      readonly metrics: MetricResult[];
      readonly result_summary: string;
      readonly prompt_version: string;
      readonly acb_final_decision: BossDecision | null;
    }
  | { readonly id: string; readonly error: string };

export type Report = { readonly mode: Mode; readonly cases_total: number; readonly cases_passing: number; readonly rows: Row[] };

const Payload = z.object({ result: EstimationResult, prompt_version: z.string(), acb: z.object({ final_decision: BossDecision }).optional() });
const GuardrailDetail = z.object({ detail: z.object({ reason: z.enum(["prompt_injection", "moderation", "pii"]), message: z.string() }) });

/**
 * Un caso que espera fuera de alcance y que los guardarraíles de entrada rechazan (400) ya tiene su respuesta: es el
 * mismo sobre que daría el modelo (0 €, 1 semana, "Out of scope:"), así que las métricas lo puntúan como un acierto.
 */
function guardrailPayload(reason: string, message: string): z.infer<typeof Payload> {
  return {
    result: {
      summary: `Out of scope: rejected by input guardrail (${reason}): ${message}`.slice(0, 1500),
      confidence_pct: 0,
      phases: [NOT_ESTIMATED_PHASE],
      total_hours: NOT_ESTIMATED_PHASE.hours,
      total_cost_eur: 0,
      duration_weeks: 1,
      team: "n/a",
    },
    prompt_version: `guardrail/${reason}`,
  };
}

async function runCase(request: Request, golden: GoldenCase, mode: Mode) {
  const { session_id } = (await (await request("/api/v1/sessions", { method: "POST" })).json()) as { session_id: string };
  const body = new FormData();
  for (const field of ["transcript", "project_type", "detail_level", "output_format"] as const) body.set(field, golden[field]);
  if (golden.tier !== "auto") body.set("tier", golden.tier);
  const started = performance.now();
  const response = await request(`/api/v1/sessions/${session_id}/${mode === "acb" ? "estimate-acb" : "estimate"}`, { method: "POST", body });
  const latencyMs = Math.round(performance.now() - started);
  const json: unknown = await response.json();
  const blocked = response.status === 400 && golden.expected_out_of_scope ? GuardrailDetail.safeParse(json) : undefined;
  if (blocked?.success) return { payload: guardrailPayload(blocked.data.detail.reason, blocked.data.detail.message), latencyMs };
  if (!response.ok) throw new Error(`HTTP ${response.status}: ${JSON.stringify(json)}`);
  return { payload: Payload.parse(json), latencyMs };
}

/** Los casos en orden, uno a uno. Un caso que falla (HTTP, red, esquema) es una fila con error, no corta la tanda. */
/** Con `judge`, cada fila lleva además su nota (llm_judge), después de las deterministas; la latencia no la incluye. */
export async function runEval({
  request,
  cases,
  mode,
  judge,
  onRow,
}: {
  request: Request;
  cases: GoldenCase[];
  mode: Mode;
  judge?: Judge;
  onRow?: (row: Row) => void;
}): Promise<Report> {
  const rows: Row[] = [];
  for (const golden of cases) {
    let row: Row;
    try {
      const { payload, latencyMs } = await runCase(request, golden, mode);
      const metrics = [...runAllMetrics(golden, payload.result), ...(judge ? [await judge(golden, payload.result)] : [])];
      row = {
        id: golden.id,
        latency_ms: latencyMs,
        passed: metrics.every(({ passed }) => passed),
        metrics,
        result_summary: payload.result.summary.slice(0, 200),
        prompt_version: payload.prompt_version,
        acb_final_decision: payload.acb?.final_decision ?? null,
      };
    } catch (error) {
      row = { id: golden.id, error: String(error instanceof Error ? error.message : error).slice(0, 400) };
    }
    rows.push(row);
    onRow?.(row);
  }
  return { mode, cases_total: cases.length, cases_passing: rows.filter((row) => "passed" in row && row.passed).length, rows };
}

export function formatRow(row: Row): string {
  if ("error" in row) return `${row.id}: ERROR ${row.error}`;
  const metrics = row.metrics.map(({ name, passed, score }) => `${name}=${passed ? "PASS" : "FAIL"}(${score.toFixed(2)})`);
  const acb = row.acb_final_decision ? [`acb=${row.acb_final_decision}`] : [];
  return [row.id.padEnd(32), `${String(row.latency_ms).padStart(6)} ms`, ...metrics, ...acb].join(" | ");
}

/** Cuántos casos pasan todas las métricas, y cuántos pasa cada una (los casos con error no cuentan en ninguna). */
export function formatSummary({ cases_total, cases_passing, rows }: Report): string {
  const perMetric = new Map<string, boolean[]>();
  for (const row of rows) if ("metrics" in row) for (const { name, passed } of row.metrics) perMetric.set(name, [...(perMetric.get(name) ?? []), passed]);
  const lines = [...perMetric].map(([name, passed]) => `  ${name}: ${passed.filter(Boolean).length}/${passed.length}`);
  return ["Summary", `  ${cases_passing}/${cases_total} cases passing all metrics`, ...lines].join("\n");
}

/** La app con el proveedor real de .env, como app/server.ts, pero sin Redis ni caché semántica. */
function inProcess(): Request {
  const settings = getSettings();
  const { moderationApiKey: apiKey, llmTimeoutMs: timeoutMs } = settings;
  const estimator = createEstimator({
    settings,
    provider: createProvider(settings),
    criticProvider: createProvider(settings, settings.criticModel),
    moderate: apiKey ? openAIModeration({ apiKey, timeoutMs }) : undefined,
  });
  const app = createApp({ settings, estimator });
  return async (path, init) => app.request(path, init);
}

if (import.meta.main) {
  const { values } = parseArgs({
    options: {
      mode: { type: "string", default: "actor" },
      limit: { type: "string" },
      http: { type: "string" },
      output: { type: "string" },
      original: { type: "boolean", default: false },
      "llm-judge": { type: "boolean", default: false },
      "judge-model": { type: "string" },
    },
  });
  const mode = Mode.parse(values.mode);
  const dataset = values.original ? ORIGINAL_DATASET : CALIBRATED_DATASET;
  const cases = loadDataset(dataset).slice(0, values.limit === undefined ? undefined : z.coerce.number().int().min(1).parse(values.limit));
  const { http } = values;
  const request: Request = http ? (path, init) => fetch(new URL(path, http), init) : inProcess();
  const settings = getSettings();
  const judgeModel = values["judge-model"] ?? settings.criticModel;
  const judge = values["llm-judge"] ? llmJudge(createProvider(settings, judgeModel)) : undefined;

  // Los logs de la app también van a stdout, en JSON: `pnpm eval | grep -v '^{'` deja solo la tabla.
  console.log(`Running ${cases.length} cases from ${dataset.pathname.split("/").pop()} against mode=${mode}${judge ? ` with llm_judge (${judgeModel})` : ""}`);
  const report = await runEval({ request, cases, mode, judge, onRow: (row) => console.log(formatRow(row)) });
  console.log(`\n${formatSummary(report)}`);
  if (values.output) {
    writeFileSync(values.output, JSON.stringify(report, null, 2));
    console.log(`\nReport written to ${values.output}`);
  }
  process.exitCode = report.cases_passing === report.cases_total ? 0 : 1;
}
