/**
 * Contrato entre el cliente y el servicio IA. El cliente (static/client.ts) importa solo los tipos.
 */

import { z } from "@hono/zod-openapi";

export const ProjectType = z.enum(["mobile_app", "web_saas", "internal_tool", "data_pipeline"]).openapi("ProjectType");
export const DetailLevel = z.enum(["summary", "medium", "detailed"]).openapi("DetailLevel");
export const OutputFormat = z.enum(["phases_table", "line_items", "narrative"]).openapi("OutputFormat");

export const ReferenceProject = z
  .object({
    name: z.string().min(1).max(100),
    summary: z.string().max(500).openapi({ description: "Qué se hizo, en una o dos frases" }),
    // El máximo también impide meter un teléfono o una cuenta como número: este campo no pasa por los guardarraíles.
    hours: z.number().int().positive().max(100_000).openapi({ description: "Horas reales que costó" }),
  })
  .openapi("ReferenceProject");

export const EstimationRequest = z
  .object({
    description: z.string().min(20).max(2000).openapi({ description: "Descripción del proyecto" }),
    project_type: ProjectType,
    detail_level: DetailLevel,
    output_format: OutputFormat,
    // ponytail: máximo 5 para acotar el tamaño (y el coste) del prompt; subirlo si hace falta más contexto.
    reference_projects: z
      .array(ReferenceProject)
      .max(5)
      .nullish()
      .openapi({ description: "Proyectos parecidos ya hechos, para calibrar las horas" }),
  })
  .openapi("EstimationRequest");

// --- Salida estructurada ------------------------------------------------------------------------
// Lo que devuelve el modelo. Los rangos van al JSON Schema que recibe el proveedor; las dos reglas
// de negocio (superRefine) solo las comprueba zod, y si fallan su mensaje vuelve al modelo en el
// siguiente intento (services/structured.ts). Por eso los mensajes dicen qué corregir.

export const OUT_OF_SCOPE_PREFIX = "Out of scope:";
export const LOW_CONFIDENCE_THRESHOLD = 30;

export const Phase = z
  .object({
    name: z.string().min(1).max(80),
    hours: z.number().int().min(1).max(5000),
    cost_eur: z.number().int().min(0).max(1_000_000),
    summary: z.string().min(10).max(600),
  })
  .openapi("Phase");

const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);

// El orden de los campos es deliberado: las fases van antes que los totales, así el modelo (que genera
// de izquierda a derecha) decide las fases primero y luego solo tiene que sumarlas. Con los totales
// delante elige una cifra redonda y ajusta las fases a ella, y ahí es donde falla la suma.
export const EstimationResult = z
  .object({
    summary: z.string().min(10).max(1500),
    confidence_pct: z.number().int().min(0).max(100),
    phases: z.array(Phase).min(1).max(15),
    total_hours: z.number().int().min(1).max(50_000),
    total_cost_eur: z.number().int().min(0).max(5_000_000),
    duration_weeks: z.number().int().min(1).max(104),
    team: z.string().min(3).max(300),
  })
  .superRefine((result, ctx) => {
    const hours = sum(result.phases.map(({ hours }) => hours));
    if (hours !== result.total_hours) {
      ctx.addIssue({
        code: "custom",
        path: ["total_hours"],
        message: `Las horas de las fases suman ${hours}, pero total_hours es ${result.total_hours}: total_hours tiene que ser la suma de las fases`,
      });
    }
    const cost = sum(result.phases.map(({ cost_eur }) => cost_eur));
    if (cost !== result.total_cost_eur) {
      ctx.addIssue({
        code: "custom",
        path: ["total_cost_eur"],
        message: `El coste de las fases suma ${cost}, pero total_cost_eur es ${result.total_cost_eur}: total_cost_eur tiene que ser la suma de las fases`,
      });
    }
    if (result.confidence_pct < LOW_CONFIDENCE_THRESHOLD && !result.summary.startsWith(OUT_OF_SCOPE_PREFIX)) {
      ctx.addIssue({
        code: "custom",
        path: ["summary"],
        message: `Con confidence_pct < ${LOW_CONFIDENCE_THRESHOLD} el summary tiene que empezar por "${OUT_OF_SCOPE_PREFIX}" y explicar qué falta para estimar`,
      });
    }
  })
  .openapi("EstimationResult");

/** Cuántas fases pide para cada nivel de detalle el prompt de las sesiones, con las mismas cifras. */
export const PHASE_COUNT: Record<DetailLevel, readonly [min: number, max: number]> = { summary: [3, 5], medium: [5, 8], detailed: [8, 15] };

/**
 * EstimationResult más el número de fases del nivel de detalle, para los turnos de sesión. Va aparte porque
 * /estimate sigue con prompts (v3) que no fijan las fases. Un fuera de alcance queda exento: es una sola fase.
 */
const withPhaseCount = (detailLevel: DetailLevel) => {
  const [min, max] = PHASE_COUNT[detailLevel];
  return EstimationResult.superRefine(({ phases, confidence_pct, summary }, ctx) => {
    if (confidence_pct < LOW_CONFIDENCE_THRESHOLD || summary.startsWith(OUT_OF_SCOPE_PREFIX)) return;
    if (phases.length >= min && phases.length <= max) return;
    ctx.addIssue({
      code: "custom",
      path: ["phases"],
      message: `Con detail_level "${detailLevel}" tiene que haber entre ${min} y ${max} fases y hay ${phases.length}: ${phases.length < min ? "divide las fases más grandes" : "agrupa las más pequeñas"} y vuelve a cuadrar los totales`,
    });
  });
};
export const SessionEstimationResult = {
  summary: withPhaseCount("summary"),
  medium: withPhaseCount("medium"),
  detailed: withPhaseCount("detailed"),
} satisfies Record<DetailLevel, z.ZodType<EstimationResult>>;

export const CacheKind = z.enum(["exact", "semantic"]).openapi("CacheKind");

export const EstimationResponse = z
  .object({
    result: EstimationResult,
    prompt_version: z.string().openapi({ description: "Versión del prompt que generó el resultado" }),
    cached: CacheKind.nullable().openapi({ description: "De qué caché viene el resultado; null si lo generó el modelo ahora" }),
  })
  .openapi("EstimationResponse");

// --- Actor-Critic-Boss ---------------------------------------------------------------------------
// El Critic audita una estimación y devuelve este objeto, nunca texto libre: el Boss decide leyendo
// verdict y la severidad de cada issue, sin interpretar prosa. No hay categoría para las sumas: EstimationResult ya las
// impone, así que un error de cuentas del Critic solo podría ser un falso positivo que llega al usuario como salvedad.

export const CriticIssue = z
  .object({
    category: z.enum(["hallucination", "scope_mismatch", "phase_imbalance", "missing_assumption", "unrealistic_estimate", "tier_mismatch"]),
    severity: z.enum(["critical", "major", "minor"]),
    field_path: z.string().min(1).max(120).openapi({ description: "Campo de la estimación: summary, total_cost_eur, phases[2].hours…" }),
    description: z.string().min(5).max(500),
    suggested_fix: z.string().max(300).nullable(),
  })
  .openapi("CriticIssue");

export const CriticFeedback = z
  .object({
    verdict: z.enum(["accept", "needs_iteration", "reject"]),
    issues: z.array(CriticIssue).max(12),
    confidence_in_review: z.number().int().min(0).max(100),
  })
  .superRefine(({ verdict, issues }, ctx) => {
    // Un issue minor no merece otra llamada al actor: con solo minors, el veredicto es accept.
    if (verdict === "needs_iteration" && !issues.some(({ severity }) => severity !== "minor")) {
      ctx.addIssue({ code: "custom", path: ["verdict"], message: "needs_iteration exige al menos un issue critical o major; con solo minors, accept" });
    }
    if (verdict === "reject" && issues.length === 0) {
      ctx.addIssue({ code: "custom", path: ["issues"], message: "reject exige al menos un issue que explique por qué" });
    }
  })
  .openapi("CriticFeedback");

export const BossDecision = z.enum(["accept", "iterate", "synthesize"]).openapi("BossDecision");

/** Una ronda de actor + critic, para enseñar en el panel qué marcó el Critic y qué decidió el Boss. */
export const AcbIteration = z
  .object({
    iteration: z.number().int().min(0),
    decision_after: BossDecision,
    critic_verdict: CriticFeedback.shape.verdict,
    critic_confidence: z.number().int().min(0).max(100),
    issue_summary: z.array(z.string()).openapi({ description: "Los 5 primeros issues: [severity] category @ field_path" }),
  })
  .openapi("AcbIteration");

export const BossTrace = z
  .object({ iterations: z.array(AcbIteration), final_decision: BossDecision, iterations_run: z.number().int().min(0) })
  .openapi("BossTrace");

export const AcbResponse = EstimationResponse.extend({ acb: BossTrace }).openapi("AcbResponse");

export const PromptPreview = z
  .object({ prompt_version: z.string(), system: z.string(), user: z.string() })
  .openapi("PromptPreview");

export type PromptPreview = z.infer<typeof PromptPreview>;
export type ReferenceProject = z.infer<typeof ReferenceProject>;
export type ProjectType = z.infer<typeof ProjectType>;
export type DetailLevel = z.infer<typeof DetailLevel>;
export type OutputFormat = z.infer<typeof OutputFormat>;
export type EstimationRequest = z.infer<typeof EstimationRequest>;
export type Phase = z.infer<typeof Phase>;
export type EstimationResult = z.infer<typeof EstimationResult>;
export type CacheKind = z.infer<typeof CacheKind>;
export type EstimationResponse = z.infer<typeof EstimationResponse>;
export type CriticIssue = z.infer<typeof CriticIssue>;
export type CriticFeedback = z.infer<typeof CriticFeedback>;
export type BossDecision = z.infer<typeof BossDecision>;
export type AcbIteration = z.infer<typeof AcbIteration>;
export type BossTrace = z.infer<typeof BossTrace>;
export type AcbResponse = z.infer<typeof AcbResponse>;
