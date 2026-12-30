/**
 * REPORT.md a partir del CSV y el JSONL de run.ts: la tabla resumen por escenario × adjunto con P50/P95 e IC 95 %
 * (bootstrap con la semilla del run), las tres curvas como tablas, los codos, las ráfagas, el marcador de
 * PREDICTIONS.md y la conciliación de costes. La lectura (marcador de predicciones y los dos párrafos) la escribe una
 * persona tras el run en READING.md, que se copia al final: así regenerar las tablas no la borra.
 *
 *   node evals/stress/report.ts --input evals/stress/results.csv --output evals/stress/REPORT.md
 */

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { gunzipSync } from "node:zlib";

import { parseSettings } from "../../app/config.ts";
import { jsonlPath } from "./run.ts";
import { bootstrapCI, coefficientOfVariation, type Interval, mean, percentile, repeatsFromPilot, twoSegmentFit } from "./stats.ts";

export type CsvRow = Record<string, string>;

/** El CSV que escribe run.ts: comillas dobles para los campos con coma, comilla o salto de línea. */
export function parseCsv(text: string): CsvRow[] {
  const records: string[][] = [];
  let field = "";
  let record: string[] = [];
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (quoted) {
      if (char === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (char === '"') quoted = false;
      else field += char;
    } else if (char === '"') quoted = true;
    else if (char === ",") {
      record.push(field);
      field = "";
    } else if (char === "\n") {
      records.push([...record, field]);
      record = [];
      field = "";
    } else field += char;
  }
  if (field || record.length) records.push([...record, field]);
  const [header = [], ...body] = records;
  return body.map((values) => Object.fromEntries(header.map((column, i) => [column, values[i] ?? ""])));
}

const num = (value: string | undefined) => (value === undefined || value === "" ? null : Number(value));
const nums = (rows: readonly CsvRow[], column: string) =>
  rows.map((row) => num(row[column])).filter((value): value is number => value !== null && Number.isFinite(value));
const fmt = (value: number | null | undefined, digits = 0) => (value === null || value === undefined || Number.isNaN(value) ? "—" : value.toFixed(digits));
const usd = (value: number | null | undefined) => fmt(value, 6);
const ci = ({ estimate, lo, hi }: Interval) => (Number.isNaN(estimate) ? "—" : `${fmt(estimate)} [${fmt(lo)}, ${fmt(hi)}]`);
const rate = (rows: readonly CsvRow[], test: (row: CsvRow) => boolean) => (rows.length ? fmt(rows.filter(test).length / rows.length, 2) : "—");
const avg = (rows: readonly CsvRow[], column: string) => fmt(mean(nums(rows, column)), 2);
const table = (header: string[], body: (string | number)[][]) =>
  [`| ${header.join(" | ")} |`, `| ${header.map(() => "---").join(" | ")} |`, ...body.map((cells) => `| ${cells.join(" | ")} |`)].join("\n");
const groupBy = <T>(items: readonly T[], key: (item: T) => string) => {
  const groups = new Map<string, T[]>();
  for (const item of items) groups.set(key(item), [...(groups.get(key(item)) ?? []), item]);
  return groups;
};

/**
 * Las sondas que respondieron. Una sonda que falla (502: el esquema no cuadró tras todos los intentos) es un fallo
 * duro y se cuenta aparte; meterla como recall 0 mezclaría fallar duro con degradar en silencio.
 */
const answeredProbe = (row: CsvRow) => row.is_probe === "true" && row.http_status === "200";

/** Las filas que miden al modelo: respondieron y no salieron de una caché. */
const measured = (rows: readonly CsvRow[]) => rows.filter((row) => row.http_status === "200" && row.cache_hit_kind === "none");

/** Las filas de PREDICTIONS.md que son predicciones: las de su tabla, sin la cabecera ni el separador. */
export function parsePredictions(markdown: string): string[][] {
  return markdown
    .split("\n")
    .filter((line) => line.trim().startsWith("|"))
    .map((line) =>
      line
        .trim()
        .replace(/^\||\|$/g, "")
        .split("|")
        .map((cell) => cell.trim()),
    )
    .filter((cells) => !cells.every((cell) => /^:?-+:?$/.test(cell)))
    .slice(1);
}

type Call = {
  role: string;
  cost_usd: number | null;
  session_id?: string;
  turn_index?: number;
  attempt?: number;
  latency_ms?: number | null;
  prompt_tokens?: number | null;
};

/**
 * La latencia de la llamada de estimación de cada turno, por (session_id, turn_index): el primer intento y la suma de
 * todos. Es la latencia limpia: en una sesión la estimación va sola en el cable. La del turno entero no lo es siempre,
 * porque metadatos y resumen van a la vez y, detrás del proxy del sandbox, el fetch de Node los pone en fila.
 */
function estimatorLatency(calls: readonly Call[]) {
  const byTurn = new Map<string, { first: number | null; tokens: number | null; total: number }>();
  for (const call of calls) {
    if (call.role !== "estimator" || !call.session_id || call.latency_ms == null) continue;
    const key = `${call.session_id}\t${call.turn_index}`;
    const entry = byTurn.get(key) ?? { first: null, tokens: null, total: 0 };
    entry.total += call.latency_ms;
    if (call.attempt === 1) {
      entry.first = call.latency_ms;
      entry.tokens = call.prompt_tokens ?? null;
    }
    byTurn.set(key, entry);
  }
  return (row: CsvRow) => byTurn.get(`${row.session_id}\t${row.turn_index}`);
}

export function buildReport({
  rows: allRows,
  calls,
  predictions,
  reading = null,
  sessionBudgetUsd,
}: {
  rows: CsvRow[];
  calls: Call[];
  predictions: string | null;
  /** READING.md: el marcador de las predicciones y los dos párrafos de lectura, escritos tras el run. */
  reading?: string | null;
  /** El presupuesto por sesión: el runner solo vigila el de cada turno, así que este se comprueba aquí, sumando. */
  sessionBudgetUsd?: number;
}): string {
  // Las tablas son del baseline (arm none); los brazos de control solo entran en su sección y en el gasto.
  const isBaseline = (row: CsvRow) => !row.arm || row.arm === "none";
  const rows = allRows.filter(isBaseline);
  const controls = allRows.filter((row) => !isBaseline(row));
  const seed = Number(rows[0]?.run_seed ?? 1);
  const median = (sample: readonly number[]) => percentile(sample, 50);
  const p95 = (sample: readonly number[]) => percentile(sample, 95);
  const sessions = rows.filter((row) => row.unit === "session");
  const bursts = rows.filter((row) => row.unit === "burst");
  const models = [...new Set(rows.map((row) => row.model).filter(Boolean))];
  const dryRun = models.some((model) => model?.includes("dry-run"));
  const defaults = parseSettings({ OPENAI_API_KEY: "x" });
  const out: string[] = [];
  const estimate = estimatorLatency(calls);
  const estimateMs = (group: readonly CsvRow[]) =>
    measured(group)
      .map((row) => estimate(row)?.total)
      .filter((ms): ms is number => ms !== undefined);

  out.push("# Stress test del CAG: dónde rompe", "");
  if (dryRun) out.push("> **DRY-RUN.** Estas cifras salen del proveedor falso de `--dry-run`: prueban la tubería, no dicen nada del CAG.", "");
  out.push(
    `Generado por \`evals/stress/report.ts\` a partir de ${rows.length} filas (${new Set(sessions.map((r) => r.session_id)).size} sesiones, ` +
      `${bursts.length} turnos en ráfaga) y ${calls.length} llamadas. Modelo: ${models.join(", ") || "—"}. Semilla: ${seed}. ` +
      `Errores: ${rows.filter((row) => row.http_status !== "200").length}.`,
    "",
    "Latencias en ms, con IC 95 % por bootstrap entre corchetes. Las latencias y los codos excluyen las filas con error y los aciertos de caché.",
    "",
  );

  // Tabla resumen: escenario × tamaño de adjunto.
  out.push("## Resumen por escenario y adjunto", "");
  const cells = [...groupBy(sessions, (row) => `${row.scenario}\t${row.attachment_kb}`)].sort(([a], [b]) => a.localeCompare(b, "en", { numeric: true }));
  out.push(
    table(
      [
        "escenario",
        "adjunto KB",
        "turnos",
        "fallos duros",
        "P50 latencia",
        "P95 latencia",
        "P50 estimación",
        "coste total USD",
        "pasa latency_budget",
        "pasa cost_budget",
        "hit exacta",
        "hit semántica",
        "recall guardado",
        "recall fuera de ventana",
        "recall usado",
      ],
      cells.map(([key, group]) => {
        const [scenario, kb] = key.split("\t");
        const latency = nums(measured(group), "latency_ms");
        const first = group.filter((row) => row.turn_index === "1");
        const probes = group.filter(answeredProbe);
        return [
          scenario ?? "",
          kb ?? "",
          group.length,
          group.filter((row) => row.http_status !== "200").length,
          ci(bootstrapCI(latency, median, { seed })),
          ci(bootstrapCI(latency, p95, { seed })),
          ci(bootstrapCI(estimateMs(group), median, { seed })),
          usd(nums(group, "cost_usd").reduce((a, b) => a + b, 0)),
          avg(group, "latency_budget"),
          avg(group, "cost_budget"),
          rate(first, (row) => row.cache_hit_kind === "exact"),
          rate(first, (row) => row.cache_hit_kind === "semantic"),
          avg(probes, "stored_recall"),
          avg(probes, "evicted_recall"),
          avg(probes, "probe_recall"),
        ];
      }),
    ),
    "",
    "Hit rates sobre los primeros turnos (los únicos que consultan las cachés). Recall sobre la fila de la sonda: guardado = el hecho está en " +
      "summary, anclas o metadatos (MemoryDriftMetric); fuera de ventana = lo mismo, solo con los hechos de turnos que ya salieron de la ventana; " +
      "usado = el hecho aparece en la respuesta a la sonda (probe_recall). " +
      "Solo sondas que respondieron: las que fallaron son fallos duros y van en su columna.",
    "",
  );

  // Curva 1: latencia vs tokens de entrada, de la llamada de estimación (primer intento): la medida limpia.
  out.push("## Curva 1: latencia de la estimación vs tokens de su prompt", "");
  const timed = measured(sessions)
    .flatMap((row) => {
      const call = estimate(row);
      return call?.first != null && call.tokens != null ? [[call.tokens, call.first] as const] : [];
    })
    .sort(([a], [b]) => a - b);
  const bins = 8;
  out.push(
    table(
      ["tramo", "prompt_tokens", "n", "P50 latencia", "P95 latencia"],
      Array.from({ length: Math.min(bins, timed.length) }, (_, b) => {
        const slice = timed.slice(Math.floor((b * timed.length) / bins), Math.floor(((b + 1) * timed.length) / bins));
        const latency = slice.map(([, ms]) => ms);
        return [b + 1, `${slice[0]?.[0] ?? "—"}–${slice.at(-1)?.[0] ?? "—"}`, slice.length, fmt(median(latency)), fmt(p95(latency))];
      }).filter(([, , n]) => n !== 0),
    ),
    "",
    "Tramos con el mismo número de llamadas (cuantiles de prompt_tokens). Primer intento de cada estimación: los reintentos son llamadas aparte.",
    "",
  );

  // Las curvas 2 y 3 aíslan N: solo el adjunto más pequeño del run (0 KB si se midió), que si no el turno 1 lleva el PDF.
  const baseKb = Math.min(...nums(sessions, "attachment_kb"));
  const base = sessions.filter((row) => num(row.attachment_kb) === baseKb);

  // Curva 2: coste acumulado vs turno, con las sesiones más largas de cada escenario.
  out.push("## Curva 2: coste acumulado vs turn_index", "");
  const byScenario = groupBy(base, (row) => row.scenario ?? "");
  const scenarioIds = [...byScenario.keys()].sort();
  const curves = new Map(
    scenarioIds.map((id) => {
      const group = byScenario.get(id) ?? [];
      const longest = Math.max(...nums(group, "n_turns"));
      const perTurn = groupBy(
        group.filter((row) => num(row.n_turns) === longest),
        (row) => row.turn_index ?? "",
      );
      const turns = [...perTurn.keys()].map(Number).sort((a, b) => a - b);
      let cumulative = 0;
      return [
        id,
        new Map(
          turns.map((turn) => [
            turn,
            {
              cost: mean(nums(perTurn.get(String(turn)) ?? [], "cost_usd")),
              cumulative: (cumulative += mean(nums(perTurn.get(String(turn)) ?? [], "cost_usd"))),
            },
          ]),
        ),
      ];
    }),
  );
  const maxTurn = Math.max(0, ...[...curves.values()].flatMap((curve) => [...curve.keys()]));
  out.push(
    table(
      ["turno", ...scenarioIds.map((id) => `${id} (acumulado USD)`)],
      Array.from({ length: maxTurn }, (_, i) => [i + 1, ...scenarioIds.map((id) => usd(curves.get(id)?.get(i + 1)?.cumulative))]),
    ),
    "",
    table(
      ["escenario", "coste turno 1 USD", "coste último turno USD", "último / primero"],
      scenarioIds.map((id) => {
        const curve = [...(curves.get(id)?.values() ?? [])];
        const first = curve[0]?.cost ?? Number.NaN;
        const last = curve.at(-1)?.cost ?? Number.NaN;
        return [id, usd(first), usd(last), `${fmt(last / first, 1)}×`];
      }),
    ),
    "",
    `Media por turno de las sesiones de N máximo (la última fila de cada escenario es la sonda), con adjunto de ${baseKb} KB y todas las repeticiones.`,
    "",
  );

  // Curva 3: recall vs N.
  out.push("## Curva 3: recall vs N (MemoryDriftMetric y sonda)", "");
  const probes = base.filter(answeredProbe);
  const lengths = [...new Set(nums(probes, "n_turns"))].sort((a, b) => a - b);
  out.push(
    table(
      ["N", ...scenarioIds.flatMap((id) => [`${id} guardado`, `${id} fuera de ventana`, `${id} usado`, `${id} obsoleto`])],
      lengths.map((n) => [
        n,
        ...scenarioIds.flatMap((id) => {
          const group = probes.filter((row) => row.scenario === id && num(row.n_turns) === n);
          return [avg(group, "stored_recall"), avg(group, "evicted_recall"), avg(group, "probe_recall"), avg(group, "stale_retention")];
        }),
      ]),
    ),
    "",
    `Con adjunto de ${baseKb} KB. Obsoleto = hechos ya sustituidos (React Native tras el turno 5, 30.000 € tras el 8) que la sesión sigue guardando.`,
    "",
  );

  // Brazo de control: las mismas celdas sin memoria visible (MEMORY_ABLATION=window_only).
  if (controls.length > 0) {
    out.push("## Brazo de control: sin memoria visible (window_only)", "");
    const controlProbes = controls.filter(answeredProbe);
    const cellsOf = [...groupBy(controlProbes, (row) => `${row.arm}\t${row.scenario}\t${row.n_turns}\t${row.attachment_kb}`)].sort(([a], [b]) =>
      a.localeCompare(b, "en", { numeric: true }),
    );
    out.push(
      table(
        ["brazo", "escenario", "N", "adjunto KB", "sondas", "guardado baseline", "guardado control", "usado baseline", "usado control"],
        cellsOf.map(([key, group]) => {
          const [arm = "", scenario = "", n = "", kb = ""] = key.split("\t");
          const twin = probes.filter((row) => row.scenario === scenario && row.n_turns === n && row.attachment_kb === kb);
          return [
            arm,
            scenario,
            n,
            kb,
            group.length,
            avg(twin, "stored_recall"),
            avg(group, "stored_recall"),
            avg(twin, "probe_recall"),
            avg(group, "probe_recall"),
          ];
        }),
      ),
      "",
      "El control calcula la memoria igual (guardado parecido) pero no se la enseña al modelo: la diferencia en «usado» es lo que aporta la memoria.",
      "",
    );
  }

  // Adjuntos.
  out.push("## Adjuntos: tamaño, truncado y agujas", "");
  const firstTurns = sessions.filter((row) => row.turn_index === "1");
  out.push(
    table(
      ["adjunto KB", "n", "chars de adjunto (media)", "tokens_in (media)", "P50 latencia", "recall de agujas", "agujas encontradas"],
      [...groupBy(firstTurns, (row) => row.attachment_kb ?? "")]
        .sort(([a], [b]) => Number(a) - Number(b))
        .map(([kb, group]) => {
          const found = [
            ...groupBy(
              group.flatMap((row) => (row.needles_found ?? "").split(" ").filter(Boolean)),
              (id) => id,
            ),
          ].map(([id, hits]) => `${id}×${hits.length}`);
          return [
            kb,
            group.length,
            avg(group, "attachments_total_chars"),
            avg(group, "tokens_in"),
            fmt(median(nums(measured(group), "latency_ms"))),
            avg(group, "needle_recall"),
            found.join(" ") || "—",
          ];
        }),
    ),
    "",
    `Cada adjunto se corta en MAX_ATTACHMENT_CHARS (${defaults.maxAttachmentChars.toLocaleString("es-ES")} por defecto): la aguja needle_past_cap no debería aparecer nunca.`,
    "",
  );

  // Ráfagas.
  out.push("## Ráfagas: primeros turnos a la vez", "");
  out.push(
    table(
      ["concurrencia", "n", "P50 latencia turno", "P95 latencia turno", "P50 estimación", "P95 estimación", "CV estimación", "errores"],
      [...groupBy(bursts, (row) => row.burst_concurrency ?? "")]
        .sort(([a], [b]) => Number(a) - Number(b))
        .map(([c, group]) => {
          const latency = nums(measured(group), "latency_ms");
          const estimation = estimateMs(group);
          return [
            c,
            group.length,
            ci(bootstrapCI(latency, median, { seed })),
            ci(bootstrapCI(latency, p95, { seed })),
            ci(bootstrapCI(estimation, median, { seed })),
            ci(bootstrapCI(estimation, p95, { seed })),
            fmt(coefficientOfVariation(estimation), 2),
            group.filter((row) => row.http_status !== "200").length,
          ];
        }),
    ),
    "",
    "Cada ráfaga en un proceso nuevo (`campaign.sh bursts-cold`). La estimación es la primera oleada de peticiones a la vez y es la " +
      "medida limpia. La latencia del turno incluye los metadatos que van detrás, y esos salen en fila: en un proceso que ya ha " +
      "hecho peticiones, el fetch de Node detrás del proxy del sandbox reutiliza una sola conexión. Fuera de un proxy así no pasa.",
    "",
  );

  // Codos.
  out.push("## Codos (ajuste de dos rectas)", "");
  const fits: [string, (readonly [number, number])[]][] = [
    ["latencia de la estimación vs prompt_tokens", [...timed]],
    [
      "cost_usd por turno vs turn_index",
      base.filter((row) => row.is_probe !== "true" && row.http_status === "200").map((row) => [num(row.turn_index) ?? 0, num(row.cost_usd) ?? 0] as const),
    ],
    ["probe_recall vs N", probes.filter((row) => row.probe_recall !== "").map((row) => [num(row.n_turns) ?? 0, num(row.probe_recall) ?? 0] as const)],
  ];
  out.push(
    table(
      ["curva", "codo en x =", "pendiente antes", "pendiente después", "SSE dos rectas / una"],
      fits.map(([name, points]) => {
        const fit = twoSegmentFit(points);
        if (!fit) return [name, "—", "—", "—", "—"];
        return [name, fit.breakpoint, fmt(fit.left.slope, 6), fmt(fit.right.slope, 6), fmt(fit.singleSse ? fit.sse / fit.singleSse : Number.NaN, 2)];
      }),
    ),
    "",
    "Un cociente de SSE cercano a 1 significa que dos rectas no explican mejor que una: no hay codo.",
    "",
  );

  // Repeticiones.
  out.push("## Cuántas repeticiones hacen falta", "");
  out.push(
    "Regla: tantas muestras como hagan que la semianchura del IC 95 % de la P50 de latencia sea ≤ 10 % de la propia P50, suponiendo que la " +
      "semianchura encoge con 1/√n desde la del piloto: n = ⌈n_piloto · (h_piloto / (0,1 · P50))²⌉. Se mide sobre los primeros turnos de cada celda.",
    "",
    table(
      ["escenario", "adjunto KB", "n piloto", "P50", "semianchura relativa", "n necesario"],
      cells.map(([key, group]) => {
        const [scenario, kb] = key.split("\t");
        const latency = nums(measured(group.filter((row) => row.turn_index === "1")), "latency_ms");
        const rule = latency.length >= 2 ? repeatsFromPilot(latency, { seed }) : null;
        return [scenario ?? "", kb ?? "", latency.length, fmt(rule?.p50), rule ? `${fmt(rule.relativeHalfWidth * 100, 1)} %` : "—", rule ? fmt(rule.n) : "—"];
      }),
    ),
    "",
  );

  // Predicciones.
  out.push("## Predicciones", "");
  const predicted = predictions ? parsePredictions(predictions) : [];
  out.push(
    predicted.length
      ? table(
          ["id", "predicción (escrita antes del run, sin cambiar)"],
          predicted.map(([id = "", prediction = ""]) => [id, prediction]),
        )
      : "Sin PREDICTIONS.md (o sin filas en su tabla): escribe las predicciones antes del run real.",
    "",
    "Lo observado y el veredicto de cada una están en el marcador de la lectura, al final.",
    "",
  );

  // Conciliación de costes.
  out.push("## Conciliación de costes", "");
  const csvTotal = nums(allRows, "cost_usd").reduce((a, b) => a + b, 0);
  const jsonlTotal = calls.reduce((total, { cost_usd }) => total + (cost_usd ?? 0), 0);
  const byRole = [...groupBy(calls, ({ role }) => role)].map(
    ([role, group]) => [role, group.length, usd(group.reduce((t, { cost_usd }) => t + (cost_usd ?? 0), 0))] as (string | number)[],
  );
  out.push(
    table(
      ["fuente", "USD"],
      [
        ["suma de cost_usd del CSV (por turno)", usd(csvTotal)],
        ["suma de cost_usd del JSONL (por llamada)", usd(jsonlTotal)],
        ["total del panel del proveedor", "ver la lectura"],
      ],
    ),
    "",
    table(["rol", "llamadas", "USD"], byRole),
    "",
    `Llamadas sin coste informado: ${calls.filter(({ cost_usd }) => cost_usd === null).length}. Turnos con cost_complete=false: ${rows.filter((row) => row.cost_complete === "false").length}. ` +
      "Los reintentos internos del SDK (LLM_RETRIES) no se ven aquí: los cobra el proveedor y solo aparecen en su panel.",
    "",
  );

  // Coste por sesión: suma de los turnos de cada session_id (la sonda incluida).
  out.push("## Coste por sesión", "");
  const perSession = [...groupBy(sessions, (row) => `${row.scenario}\t${row.n_turns}\t${row.attachment_kb}`)]
    .sort(([a], [b]) => a.localeCompare(b, "en", { numeric: true }))
    .map(([key, group]) => {
      const totals = [...groupBy(group, (row) => row.session_id ?? "")].map(([, turns]) => nums(turns, "cost_usd").reduce((a, b) => a + b, 0));
      const over = sessionBudgetUsd === undefined ? "—" : `${totals.filter((total) => total > sessionBudgetUsd).length}/${totals.length}`;
      return [...key.split("\t"), totals.length, usd(median(totals)), usd(Math.max(...totals)), over] as (string | number)[];
    });
  out.push(
    table(
      ["escenario", "N", "adjunto KB", "sesiones", "P50 USD", "máx USD", `sobre ${sessionBudgetUsd === undefined ? "presupuesto" : usd(sessionBudgetUsd)}`],
      perSession,
    ),
    "",
  );

  // Constantes.
  out.push("## Constantes medidas (no se cambian)", "");
  out.push(
    table(
      ["constante", "valor por defecto", "nota"],
      [
        ["SESSION_MAX_TURNS", defaults.sessionMaxTurns, "la ventana del historial"],
        ["MAX_ATTACHMENT_CHARS", defaults.maxAttachmentChars, "el ejercicio habla de 60.000: este repo corta en 20.000"],
        ["transcript del formulario", "20.000 caracteres", "SessionTurnForm"],
        ["MAX_ATTACHMENTS", 5, "por turno"],
        ["STRUCTURED_MAX_ATTEMPTS", defaults.structuredMaxAttempts, "cada reintento se paga"],
      ],
    ),
    "",
    "Valores por defecto de app/config.ts; si el run usó otro .env, mandan los de ese .env.",
    "",
  );

  out.push(
    reading?.trim() ||
      "## Dónde empieza a romperse mi CAG y por qué\n\nTODO: escribe READING.md (marcador de predicciones y los dos párrafos de lectura) tras el run real.",
    "",
  );
  return out.join("\n");
}

if (import.meta.main) {
  const { values } = parseArgs({
    options: {
      input: { type: "string", default: "evals/stress/results.csv" },
      output: { type: "string", default: "evals/stress/REPORT.md" },
      predictions: { type: "string", default: "evals/stress/PREDICTIONS.md" },
      reading: { type: "string", default: "evals/stress/READING.md" },
      "session-budget-usd": { type: "string" },
    },
  });
  const rows = parseCsv(readFileSync(values.input, "utf8"));
  // En el repo el JSONL va comprimido (results.calls.jsonl.gz, ~10× menos); el sin comprimir, si está, manda.
  const jsonl = jsonlPath(values.input);
  const calls = (existsSync(jsonl) ? readFileSync(jsonl, "utf8") : gunzipSync(readFileSync(`${jsonl}.gz`)).toString("utf8"))
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Call);
  const predictions = existsSync(values.predictions) ? readFileSync(values.predictions, "utf8") : null;
  const reading = existsSync(values.reading) ? readFileSync(values.reading, "utf8") : null;
  writeFileSync(
    values.output,
    buildReport({
      rows,
      calls,
      predictions,
      reading,
      sessionBudgetUsd: values["session-budget-usd"] === undefined ? undefined : Number(values["session-budget-usd"]),
    }),
  );
  process.stderr.write(`${values.output}: ${rows.length} filas, ${calls.length} llamadas\n`);
}
