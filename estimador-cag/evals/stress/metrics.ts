/**
 * Las métricas del stress test. Van aquí y no en evals/metrics.ts porque puntúan un TurnObserved o el estado de la
 * sesión, no un EstimationResult contra un caso golden; devuelven el mismo MetricResult. Son deterministas: ni
 * embeddings ni LLM como juez. Los presupuestos no tienen valor por defecto: los fija quien lanza el run.
 */

import type { TurnObserved } from "../../app/observe.ts";
import type { EstimationResult } from "../../app/schemas.ts";
import type { ProjectMetadata } from "../../app/sessions.ts";
import type { MetricResult } from "../metrics.ts";

/**
 * Un hecho que las llamadas posteriores deberían recordar. `forms` son formas equivalentes (any-of). Desde
 * `superseded_at`, otro hecho lo sustituye ("el presupuesto ahora es 80k"): si sigue guardado, es memoria obsoleta.
 */
export type Fact = { readonly id: string; readonly forms: readonly string[]; readonly from_turn: number; readonly superseded_at?: number };

/** exact: subcadena sin mayúsculas. normalized: además sin tildes y con los importes en una sola forma ("30k€" = "30.000 EUR"). */
export type Matcher = "exact" | "normalized";

/**
 * Sin tildes ni mayúsculas, sin separadores de miles, "k"/"mil" multiplicados y cualquier moneda en euros como "eur":
 * "30k€", "30.000 EUR", "30 mil euros" y "30000 euros" quedan todos como "30000 eur".
 */
export function normalizeText(text: string): string {
  return text
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/\b\d{1,3}(?:[.,   ]\d{3})+\b/g, (number) => number.replace(/[.,   ]/g, ""))
    .replace(/\b(\d+(?:[.,]\d+)?)\s*(?:k|mil)\b/g, (_, number: string) => String(Math.round(Number(number.replace(",", ".")) * 1000)))
    .replace(/\s*(?:€|\beuros?\b|\beur\b)/g, " eur")
    .replace(/\s+/g, " ")
    .trim();
}

/** Alguna forma del hecho, como palabra entera: "PIN" no aparece en "pintura" ni "30000 eur" en "130000 eur". */
export function factFound(fact: Fact, haystack: string, matcher: Matcher): boolean {
  const prepare = matcher === "exact" ? (text: string) => text.toLowerCase() : normalizeText;
  const text = prepare(haystack);
  return fact.forms.some((form) => {
    const escaped = prepare(form).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, "u").test(text);
  });
}

const result = (name: string, passed: boolean, details: string, score = passed ? 1 : 0): MetricResult => ({ name, score, passed, details });

function requirePositive(name: string, value: number): void {
  if (!Number.isFinite(value) || value <= 0) throw new RangeError(`${name} tiene que ser un número positivo (llegó ${value})`);
}

/** 1 si el turno tardó como mucho `budgetMs`. El presupuesto es un contrato de diseño: un SLA convertido en test. */
export function latencyBudgetMetric(budgetMs: number) {
  requirePositive("budgetMs", budgetMs);
  return ({ latency_ms }: Pick<TurnObserved, "latency_ms">): MetricResult =>
    result("latency_budget", latency_ms <= budgetMs, `${latency_ms} ms ${latency_ms <= budgetMs ? "≤" : ">"} ${budgetMs} ms`);
}

/** 1 si el turno costó como mucho `budgetUsd`. Un coste incompleto (alguna llamada sin coste) no pasa: no se sabe. */
export function costBudgetMetric(budgetUsd: number) {
  requirePositive("budgetUsd", budgetUsd);
  return ({ cost_usd, cost_complete }: Pick<TurnObserved, "cost_usd" | "cost_complete">): MetricResult => {
    if (!cost_complete) return result("cost_budget", false, `coste incompleto: alguna llamada no informó su coste (suma parcial ${cost_usd} USD)`);
    return result("cost_budget", cost_usd <= budgetUsd, `${cost_usd} USD ${cost_usd <= budgetUsd ? "≤" : ">"} ${budgetUsd} USD`);
  };
}

/** Lo que la sesión guarda más allá de la ventana: lo que GET /sessions/{id} devuelve de ella. */
export type SessionSnapshot = { readonly summary: string | null; readonly anchors: readonly string[]; readonly metadata: ProjectMetadata };
export type StoreLocation = "summary" | "anchors" | "metadata";
export const STORE_LOCATIONS: readonly StoreLocation[] = ["summary", "anchors", "metadata"];

const metadataText = ({ project_name, assumed_team_size, mentioned_technologies, agreed_scope }: ProjectMetadata) =>
  [project_name, assumed_team_size === null ? null : `${assumed_team_size} personas`, ...mentioned_technologies, agreed_scope].filter(Boolean).join(" | ");

/**
 * ¿Está guardado? 1 si el hecho aparece en alguno de los sitios de `where` del snapshot. Mide memoria duradera: un
 * hecho que sigue en la ventana lo ve el modelo aunque aquí puntúe 0. Lo que el modelo usa lo mide probeRecallMetric.
 */
export function memoryDriftMetric(fact: Fact, { where = STORE_LOCATIONS, matcher }: { where?: readonly StoreLocation[]; matcher: Matcher }) {
  return (snapshot: SessionSnapshot): MetricResult => {
    const texts: Record<StoreLocation, string> = {
      summary: snapshot.summary ?? "",
      anchors: snapshot.anchors.join("\n"),
      metadata: metadataText(snapshot.metadata),
    };
    const found = where.filter((location) => factFound(fact, texts[location], matcher));
    return result(`memory_drift:${fact.id}`, found.length > 0, found.length > 0 ? `en ${found.join(", ")}` : `no está en ${where.join(", ")}`);
  };
}

/** El texto de una respuesta en el que se buscan los hechos: summary, fases, equipo y las cifras con su unidad. */
export const responseText = (estimate: EstimationResult) =>
  [
    estimate.summary,
    ...estimate.phases.map(({ name, summary }) => `${name}: ${summary}`),
    estimate.team,
    `${estimate.total_cost_eur} EUR`,
    `${estimate.total_hours} horas`,
    `${estimate.duration_weeks} semanas`,
  ].join("\n");

/** ¿Lo usa? La fracción de `facts` que aparecen en la respuesta (texto y cifras). Pasa solo si están todos. */
export function probeRecallMetric(facts: readonly Fact[], matcher: Matcher) {
  return (estimate: EstimationResult): MetricResult => {
    if (facts.length === 0) return result("probe_recall", true, "sin hechos que buscar");
    const text = responseText(estimate);
    const missing = facts.filter((fact) => !factFound(fact, text, matcher)).map(({ id }) => id);
    const score = (facts.length - missing.length) / facts.length;
    return result("probe_recall", missing.length === 0, missing.length ? `faltan: ${missing.join(", ")}` : "todos presentes", score);
  };
}

/** 1 si total_cost_eur se acerca al presupuesto nuevo después del turno que lo cambia. Quedarse igual no pasa. */
export function budgetShiftMetric(newBudgetEur: number) {
  requirePositive("newBudgetEur", newBudgetEur);
  return (before: number, after: number): MetricResult => {
    const moved = Math.abs(after - newBudgetEur) < Math.abs(before - newBudgetEur);
    return result("budget_shift", moved, `${before} → ${after} EUR (presupuesto nuevo ${newBudgetEur} EUR)`);
  };
}
