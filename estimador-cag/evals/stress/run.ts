/**
 * El stress test del CAG: escenarios multi-turno × tamaños de adjunto × repeticiones, más ráfagas de primeros turnos
 * a la vez, en un orden barajado con semilla. Cada turno es una fila del CSV con su TurnObserved (que se lee de
 * GET /sessions/{id}) y las métricas de metrics.ts; cada llamada al proveedor, una línea del JSONL de al lado.
 *
 * En proceso por defecto (createApp con el proveedor de .env, como evals/run.ts: caché exacta en memoria, sin
 * semántica); --http BASE contra un servidor ya arrancado; --dry-run con un proveedor falso, sin llamar a ningún LLM.
 * El primer turno de cada sesión lleva una referencia única: si no, las repeticiones saldrían de la caché exacta.
 *
 *   node evals/stress/run.ts --dry-run --repeats 1 --output /tmp/stress.csv
 *   node evals/stress/run.ts --max-usd 2 --latency-budget-ms 4000 --cost-budget-usd 0.01 --scenarios growing --lengths 1,6
 *   node evals/stress/run.ts --http http://localhost:8000 --max-usd 5
 *
 * Sin --dry-run, --max-usd es obligatorio: el run se corta en cuanto la suma del coste que informa el proveedor lo
 * alcanza, o en cuanto un turno no informa su coste (con él, el tope no se puede vigilar).
 */

import { readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";

import { z } from "zod";

import { getSettings, parseSettings } from "../../app/config.ts";
import { openAIModeration } from "../../app/guardrails/input.ts";
import { createApp } from "../../app/main.ts";
import type { TurnObserved } from "../../app/observe.ts";
import { SessionState } from "../../app/routers/sessions.ts";
import { EstimationResult } from "../../app/schemas.ts";
import { createEstimator } from "../../app/services/llm-service.ts";
import { createProvider, type Provider } from "../../app/services/providers.ts";
import type { MetricResult } from "../metrics.ts";
import type { Request } from "../run.ts";
import { DryRunProvider } from "./fake-provider.ts";
import { type AttachmentKb, attachmentText, buildPdfs, pdfPath } from "./fixtures/build-pdfs.ts";
import {
  budgetShiftMetric,
  costBudgetMetric,
  type Fact,
  latencyBudgetMetric,
  type Matcher,
  memoryDriftMetric,
  probeRecallMetric,
  type SessionSnapshot,
} from "./metrics.ts";
import { activeFacts, LENGTHS, PROBE, SCENARIOS, type Scenario, staleFacts } from "./scenarios.ts";
import { shuffle } from "./stats.ts";

export const ATTACHMENT_SIZES = [0, 5, 20, 50, 100] as const;
export type AttachmentSize = (typeof ATTACHMENT_SIZES)[number];
export const BURSTS = [1, 2, 4, 8, 16] as const;
/** El brazo del run (MEMORY_ABLATION del proceso que estima): none es el baseline, window_only el control sin memoria. */
const ARM = process.env.MEMORY_ABLATION || "none";

/** Una unidad del plan: una sesión completa (N turnos y la sonda) o una ráfaga de primeros turnos a la vez. */
export type Unit =
  | { readonly kind: "session"; readonly scenario: Scenario; readonly n: number; readonly kb: AttachmentSize; readonly repeat: number }
  | { readonly kind: "burst"; readonly concurrency: number; readonly repeat: number };

export type StressOptions = {
  readonly request: Request;
  readonly scenarios: readonly Scenario[];
  readonly lengths: readonly number[];
  readonly attachmentSizes: readonly AttachmentSize[];
  readonly repeats: number;
  readonly bursts: readonly number[];
  readonly seed: number;
  readonly matcher: Matcher;
  /** Sin valor, la columna se queda vacía: los presupuestos los fija quien lanza el run. */
  readonly latencyBudgetMs?: number;
  readonly costBudgetUsd?: number;
  /** El tope de gasto: la suma de cost_usd informado. Sin él no se vigila (solo para --dry-run). */
  readonly maxUsd?: number;
  readonly onRow?: (row: Row) => void;
};

/** Las columnas del CSV, en orden: metadatos del run, los escalares de TurnObserved y una por métrica. */
export const COLUMNS = [
  "run_seed",
  "arm",
  "order_index",
  "unit",
  "scenario",
  "n_turns",
  "attachment_kb",
  "repeat",
  "burst_concurrency",
  "is_probe",
  "http_status",
  "error",
  "client_latency_ms",
  "turn_index",
  "session_id",
  "enriched_transcript_chars",
  "attachments_total_chars",
  "messages_in_window",
  "anchors_count",
  "summary_chars",
  "tokens_in",
  "tokens_out",
  "cached_tokens",
  "cost_usd",
  "latency_ms",
  "cache_hit_kind",
  "last_resolved_tier",
  "calls_per_turn",
  "cost_complete",
  "cost_estimator",
  "cost_metadata",
  "cost_summarizer",
  "cost_critic",
  "cost_embedding",
  "model",
  "total_cost_eur",
  "latency_budget",
  "cost_budget",
  "stored_recall",
  "evicted_recall",
  "stale_retention",
  "probe_recall",
  "needle_recall",
  "budget_shift",
  "facts_missing",
  "needles_found",
] as const;
export type Column = (typeof COLUMNS)[number];
export type Row = Partial<Record<Column, string | number | boolean | null>>;

/** Una línea del JSONL: el CallRecord tal cual, con la fila a la que pertenece. */
export type CallLine = { readonly order_index: number; readonly session_id: string; readonly turn_index: number } & TurnObserved["calls"][number];

export type StressReport = { readonly rows: Row[]; readonly calls: CallLine[]; readonly spentUsd: number; readonly aborted: string | null };

/** El plan entero, barajado con la semilla: el orden de ejecución no se correlaciona con el escenario ni el tamaño. */
export function plan({ scenarios, lengths, attachmentSizes, repeats, bursts, seed }: Omit<StressOptions, "request" | "matcher">): Unit[] {
  const units: Unit[] = [];
  for (let repeat = 1; repeat <= repeats; repeat++) {
    for (const scenario of scenarios) for (const n of lengths) for (const kb of attachmentSizes) units.push({ kind: "session", scenario, n, kb, repeat });
    for (const concurrency of bursts) units.push({ kind: "burst", concurrency, repeat });
  }
  return shuffle(units, seed);
}

class SpendCapReached extends Error {}

const Turn = z.object({ result: EstimationResult });
const metric = ({ score }: MetricResult) => score;
const mean = (scores: number[]) => (scores.length ? scores.reduce((a, b) => a + b, 0) / scores.length : null);

export async function runStress(options: StressOptions): Promise<StressReport> {
  const { request, seed, matcher, maxUsd } = options;
  const latency = options.latencyBudgetMs === undefined ? undefined : latencyBudgetMetric(options.latencyBudgetMs);
  const cost = options.costBudgetUsd === undefined ? undefined : costBudgetMetric(options.costBudgetUsd);
  const pdfs = new Map<AttachmentKb, Uint8Array>();
  if (options.attachmentSizes.some((kb) => kb > 0)) buildPdfs();
  const pdf = (kb: AttachmentKb) => pdfs.get(kb) ?? pdfs.set(kb, new Uint8Array(readFileSync(pdfPath(kb)))).get(kb)!;

  const rows: Row[] = [];
  const calls: CallLine[] = [];
  let spentUsd = 0;

  async function createSession(): Promise<string> {
    return z.object({ session_id: z.string() }).parse(await (await request("/api/v1/sessions", { method: "POST" })).json()).session_id;
  }

  /** Un turno: lo manda, lee el estado de la sesión y devuelve la fila con lo observado y la estimación (si la hubo). */
  async function sendTurn(sessionId: string, form: Scenario["form"], transcript: string, kb: AttachmentSize, base: Row) {
    const body = new FormData();
    body.set("transcript", transcript);
    for (const [key, value] of Object.entries(form)) body.set(key, value);
    if (kb !== 0) body.append("attachments", new File([pdf(kb) as BlobPart], `attach_${kb}kb.pdf`, { type: "application/pdf" }));
    const started = performance.now();
    let response: Response;
    try {
      response = await request(`/api/v1/sessions/${sessionId}/estimate`, { method: "POST", body });
    } catch (error) {
      return { row: { ...base, session_id: sessionId, error: String(error).slice(0, 300) }, estimate: null, state: null };
    }
    const json: unknown = await response.json();
    const clientLatency = Math.round(performance.now() - started);
    const state = SessionState.parse(await (await request(`/api/v1/sessions/${sessionId}`)).json());
    const observed = state.last_turn_observed;
    const estimate = response.ok ? Turn.parse(json).result : null;
    const row: Row = {
      ...base,
      http_status: response.status,
      client_latency_ms: clientLatency,
      error: response.ok ? null : JSON.stringify(json).slice(0, 300),
    };
    if (observed) {
      Object.assign(row, observedColumns(observed), { total_cost_eur: estimate?.total_cost_eur ?? null });
      calls.push(...observed.calls.map((call) => ({ order_index: Number(base.order_index), session_id: sessionId, turn_index: observed.turn_index, ...call })));
      spentUsd += observed.cost_usd;
      if (latency) row.latency_budget = metric(latency(observed));
      if (cost) row.cost_budget = metric(cost(observed));
    }
    return { row, estimate, state, observed };
  }

  /** El tope de gasto, después de cada turno: también cuenta lo que se pagó en un turno que falló. */
  function checkSpend(observed: TurnObserved | null | undefined) {
    if (maxUsd === undefined) return;
    if (observed && !observed.cost_complete)
      throw new SpendCapReached(`el turno ${observed.session_id}#${observed.turn_index} no informó su coste: el tope no se puede vigilar`);
    if (spentUsd >= maxUsd) throw new SpendCapReached(`gasto informado ${spentUsd.toFixed(4)} USD ≥ --max-usd ${maxUsd}`);
  }

  const emit = (row: Row) => {
    rows.push(row);
    options.onRow?.(row);
  };

  async function runSession(unit: Extract<Unit, { kind: "session" }>, orderIndex: number) {
    const { scenario, n, kb, repeat } = unit;
    const sessionId = await createSession();
    const needles = kb !== 0 ? attachmentText(kb).needles : [];
    const meta: Row = { run_seed: seed, arm: ARM, order_index: orderIndex, unit: "session", scenario: scenario.id, n_turns: n, attachment_kb: kb, repeat };
    let previousCost: number | null = null;
    for (let turnIndex = 1; turnIndex <= n + 1; turnIndex++) {
      const isProbe = turnIndex === n + 1;
      const scripted = scenario.turns[turnIndex - 1]?.transcript ?? "";
      const transcript = isProbe ? PROBE : turnIndex === 1 ? `${scripted}\n\n(Referencia de la reunión: S${seed}-${orderIndex})` : scripted;
      const { row, estimate, state, observed } = await sendTurn(sessionId, scenario.form, transcript, turnIndex === 1 ? kb : 0, { ...meta, is_probe: isProbe });
      if (state) Object.assign(row, memoryColumns(scenario, turnIndex, n, state, matcher));
      if (estimate && isProbe) row.probe_recall = metric(probeRecallMetric(activeFacts(scenario, n), matcher)(estimate));
      if (estimate && turnIndex === 1 && needles.length > 0) {
        const found = needles.filter((needle) => metric(probeRecallMetric([needle], matcher)(estimate)) === 1);
        row.needle_recall = found.length / needles.length;
        row.needles_found = found.map(({ id }) => id).join(" ");
      }
      const shift = scenario.budgetShift;
      if (estimate && shift && turnIndex === shift.turn && previousCost !== null)
        row.budget_shift = metric(budgetShiftMetric(shift.newBudgetEur)(previousCost, estimate.total_cost_eur));
      previousCost = estimate?.total_cost_eur ?? null;
      emit(row);
      checkSpend(observed);
      if (!estimate) return; // un turno que falla deja la sesión a medias: los siguientes no medirían lo mismo
    }
  }

  async function runBurst(unit: Extract<Unit, { kind: "burst" }>, orderIndex: number) {
    const scenario = SCENARIOS[0] as Scenario;
    const ids = await Promise.all(Array.from({ length: unit.concurrency }, createSession));
    const meta: Row = {
      run_seed: seed,
      arm: ARM,
      order_index: orderIndex,
      unit: "burst",
      scenario: "burst",
      n_turns: 1,
      attachment_kb: 0,
      repeat: unit.repeat,
      burst_concurrency: unit.concurrency,
      is_probe: false,
    };
    const transcript = (k: number) => `${scenario.turns[0]?.transcript}\n\n(Referencia de la reunión: B${seed}-${orderIndex}-${k})`;
    const results = await Promise.all(ids.map((id, k) => sendTurn(id, scenario.form, transcript(k), 0, meta)));
    for (const { row } of results) emit(row);
    for (const { observed } of results) checkSpend(observed);
  }

  let aborted: string | null = null;
  const units = plan(options);
  try {
    for (const [orderIndex, unit] of units.entries()) await (unit.kind === "session" ? runSession(unit, orderIndex) : runBurst(unit, orderIndex));
  } catch (error) {
    if (!(error instanceof SpendCapReached)) throw error;
    aborted = error.message;
  }
  return { rows, calls, spentUsd, aborted };
}

function observedColumns(observed: TurnObserved): Row {
  const { calls, cost_by_role: byRole, ...scalars } = observed;
  return {
    turn_index: scalars.turn_index,
    session_id: scalars.session_id,
    enriched_transcript_chars: scalars.enriched_transcript_chars,
    attachments_total_chars: scalars.attachments_total_chars,
    messages_in_window: scalars.messages_in_window,
    anchors_count: scalars.anchors_count,
    summary_chars: scalars.summary_chars,
    tokens_in: scalars.tokens_in,
    tokens_out: scalars.tokens_out,
    cached_tokens: calls.reduce((total, { cached_tokens }) => total + (cached_tokens ?? 0), 0),
    cost_usd: scalars.cost_usd,
    latency_ms: scalars.latency_ms,
    cache_hit_kind: scalars.cache_hit_kind,
    last_resolved_tier: scalars.last_resolved_tier,
    calls_per_turn: scalars.calls_per_turn,
    cost_complete: scalars.cost_complete,
    cost_estimator: byRole.estimator ?? 0,
    cost_metadata: byRole.metadata ?? 0,
    cost_summarizer: byRole.summarizer ?? 0,
    cost_critic: byRole.critic ?? 0,
    cost_embedding: byRole.embedding ?? 0,
    model: calls.find(({ role }) => role === "estimator")?.model ?? null,
  };
}

const snapshotOf = (state: SessionState): SessionSnapshot => ({
  summary: state.summary,
  anchors: state.anchors.map(({ transcript }) => transcript),
  metadata: state.project_metadata,
});

/**
 * ¿Está guardado? stored_recall, como en el ejercicio: los hechos vigentes de turnos anteriores a este (tras la sonda,
 * todos los de los N turnos). evicted_recall, solo los de turnos que ya salieron de la ventana: los que siguen en ella
 * van literales en el prompt, y para ellos un 0 en stored_recall no es memoria perdida. stale_retention, los hechos
 * ya sustituidos que aún se guardan.
 */
function memoryColumns(scenario: Scenario, turnIndex: number, n: number, state: SessionState, matcher: Matcher): Row {
  const snapshot = snapshotOf(state);
  const known = Math.min(turnIndex - 1, n);
  const stored = (fact: Fact) => metric(memoryDriftMetric(fact, { matcher })(snapshot)) === 1;
  const active = activeFacts(scenario, known);
  const stale = staleFacts(scenario, known);
  const lastEvicted = turnIndex - state.turns; // la ventana tiene los turnos (turnIndex - turns, turnIndex]
  const share = (facts: Fact[]) => mean(facts.map((fact) => (stored(fact) ? 1 : 0)));
  return {
    stored_recall: share(active),
    evicted_recall: share(active.filter(({ from_turn }) => from_turn <= lastEvicted)),
    stale_retention: share(stale),
    facts_missing: active
      .filter((fact) => !stored(fact))
      .map(({ id }) => id)
      .join(" "),
  };
}

const csvCell = (value: Row[Column]) => {
  const text = value === null || value === undefined ? "" : String(value);
  return /[",\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
};
export const toCsv = (rows: readonly Row[]) =>
  [COLUMNS.join(","), ...rows.map((row) => COLUMNS.map((column) => csvCell(row[column])).join(","))].join("\n") + "\n";
export const toJsonl = (calls: readonly CallLine[]) => calls.map((call) => JSON.stringify(call)).join("\n") + (calls.length ? "\n" : "");
export const jsonlPath = (csv: string) => csv.replace(/\.csv$/, "") + ".calls.jsonl";

/** La app en proceso: con el proveedor de .env, o con el falso (--dry-run) y sin claves. */
export function inProcess(dryRun: boolean): Request {
  const settings = dryRun ? parseSettings({ OPENAI_API_KEY: "dry-run" }) : getSettings();
  const { moderationApiKey: apiKey, llmTimeoutMs: timeoutMs } = settings;
  const provider: Provider = dryRun ? new DryRunProvider() : createProvider(settings);
  const estimator = createEstimator({
    settings,
    provider,
    criticProvider: dryRun ? provider : createProvider(settings, settings.criticModel),
    moderate: !dryRun && apiKey ? openAIModeration({ apiKey, timeoutMs }) : undefined,
  });
  const app = createApp({ settings, estimator });
  return async (path, init) => app.request(path, init);
}

const list = <T>(value: string, parse: (item: string) => T): T[] =>
  value
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean)
    .map(parse);

/** Las opciones de la línea de comandos, validadas: un error aquí corta antes de gastar nada. */
export function parseCli(args: string[]) {
  const { values } = parseArgs({
    args,
    options: {
      http: { type: "string" },
      "dry-run": { type: "boolean", default: false },
      scenarios: { type: "string", default: SCENARIOS.map(({ id }) => id).join(",") },
      lengths: { type: "string", default: LENGTHS.join(",") },
      "attachment-sizes": { type: "string", default: ATTACHMENT_SIZES.join(",") },
      repeats: { type: "string", default: "3" },
      burst: { type: "string", default: BURSTS.join(",") },
      seed: { type: "string", default: "1" },
      matcher: { type: "string", default: "normalized" },
      "max-usd": { type: "string" },
      "latency-budget-ms": { type: "string" },
      "cost-budget-usd": { type: "string" },
      output: { type: "string", default: "evals/stress/results.csv" },
    },
  });
  const ids = list(values.scenarios, (id) => (id === "contradiction" ? ["contradiction-anchored", "contradiction-plain"] : [id])).flat();
  const scenarios = ids.map(
    (id) => SCENARIOS.find((scenario) => scenario.id === id) ?? fail(`--scenarios: ${id} no existe (${SCENARIOS.map((s) => s.id).join(", ")})`),
  );
  const positive = z.coerce.number().positive();
  const optionalPositive = (value: string | undefined) => (value === undefined ? undefined : positive.parse(value));
  const dryRun = values["dry-run"];
  const maxUsd = optionalPositive(values["max-usd"]);
  if (!dryRun && maxUsd === undefined) fail("--max-usd es obligatorio sin --dry-run: es el tope de gasto del run");
  return {
    http: values.http,
    dryRun,
    output: values.output,
    options: {
      scenarios,
      lengths: list(values.lengths, (n) => z.coerce.number().int().min(1).max(20).parse(n)),
      attachmentSizes: list(values["attachment-sizes"], (kb) =>
        z.coerce
          .number()
          .pipe(z.union(ATTACHMENT_SIZES.map((size) => z.literal(size))))
          .parse(kb),
      ),
      repeats: z.coerce.number().int().min(1).parse(values.repeats),
      bursts: list(values.burst, (c) => z.coerce.number().int().min(1).max(64).parse(c)),
      seed: z.coerce.number().int().parse(values.seed),
      matcher: z.enum(["exact", "normalized"]).parse(values.matcher),
      maxUsd,
      latencyBudgetMs: optionalPositive(values["latency-budget-ms"]),
      costBudgetUsd: optionalPositive(values["cost-budget-usd"]),
    },
  };
}

function fail(message: string): never {
  throw new Error(message);
}

/** Cuántos turnos hará el plan, contados sin ejecutarlo: para ponerle precio antes. */
export function countTurns(units: readonly Unit[]): number {
  return units.reduce((total, unit) => total + (unit.kind === "session" ? unit.n + 1 : unit.concurrency), 0);
}

if (import.meta.main) {
  const { http, dryRun, output, options } = parseCli(process.argv.slice(2));
  if (http && dryRun) fail("--dry-run va en proceso: no se combina con --http");
  const request: Request = http ? (path, init) => fetch(new URL(path, http), init) : inProcess(dryRun);
  const units = plan(options);
  process.stderr.write(`${units.length} unidades, ${countTurns(units)} turnos${dryRun ? " (dry-run: sin LLM)" : `, tope ${options.maxUsd} USD`}\n`);
  let done = 0;
  const report = await runStress({ ...options, request, onRow: () => ++done % 100 === 0 && process.stderr.write(`  ${done} filas\n`) });
  writeFileSync(output, toCsv(report.rows));
  writeFileSync(jsonlPath(output), toJsonl(report.calls));
  process.stderr.write(
    `${report.rows.length} filas en ${output}, ${report.calls.length} llamadas en ${jsonlPath(output)}, ${report.spentUsd.toFixed(4)} USD informados\n`,
  );
  if (report.aborted) {
    process.stderr.write(`ABORTADO: ${report.aborted}\n`);
    process.exitCode = 2;
  }
  // Un run en el que todo falla (sin red, sin clave) no mide el CAG: sale con error en vez de dejar un CSV de fallos.
  const failed = report.rows.filter(({ error }) => error).length;
  if (failed > 0) process.stderr.write(`${failed} filas con error; la primera: ${report.rows.find(({ error }) => error)?.error}\n`);
  if (failed === report.rows.length) {
    process.stderr.write("NINGÚN turno salió bien: el CSV no mide nada\n");
    process.exitCode = 1;
  }
}
