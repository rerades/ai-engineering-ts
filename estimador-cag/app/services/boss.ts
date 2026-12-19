/**
 * Boss del patrón Actor-Critic-Boss: no llama a ningún LLM, solo decide qué hacer tras cada ronda.
 *
 *   actor → critic → accept           → devuelve el borrador
 *                  → needs_iteration  → si quedan rondas, el actor otra vez con el feedback; si no, synthesize
 *                  → reject           → synthesize
 *
 * synthesize devuelve el último borrador con los issues abiertos delante del summary y menos confianza. Cada
 * decisión queda en el BossTrace, así que el resultado se puede explicar con solo mirarlo.
 */

import { log } from "../log.ts";
import { type AcbIteration, type BossDecision, type BossTrace, type CriticFeedback, type EstimationResult, LOW_CONFIDENCE_THRESHOLD } from "../schemas.ts";

/** El actor recibe el feedback de la ronda anterior (null en la primera). */
export type Actor = (feedback: CriticFeedback | null) => Promise<EstimationResult>;
export type Critic = (draft: EstimationResult) => Promise<CriticFeedback>;

const SUMMARY_MAX = 1500; // el máximo de EstimationResult.summary
const CAVEATS_HEADER = "⚠ Salvedades abiertas de la revisión independiente (el bucle no llegó a converger):";

function decide({ verdict }: CriticFeedback, roundsLeft: number): BossDecision {
  if (verdict === "accept") return "accept";
  if (verdict === "reject") return "synthesize";
  return roundsLeft > 0 ? "iterate" : "synthesize";
}

/**
 * El borrador con los issues del Critic delante del summary y la confianza a la mitad, con suelo en
 * LOW_CONFIDENCE_THRESHOLD: por debajo, el summary tendría que empezar por "Out of scope:". Un borrador que ya era
 * fuera de alcance se devuelve tal cual: no tiene cifras a las que poner salvedades.
 */
function synthesize(draft: EstimationResult, { issues }: CriticFeedback): EstimationResult {
  if (draft.confidence_pct < LOW_CONFIDENCE_THRESHOLD) return draft;
  const lines = issues.map(({ severity, category, field_path, description }) => `- [${severity}] ${category} (${field_path}): ${description}`);
  return {
    ...draft,
    summary: `${[CAVEATS_HEADER, ...lines].join("\n")}\n\n${draft.summary}`.slice(0, SUMMARY_MAX),
    confidence_pct: Math.max(LOW_CONFIDENCE_THRESHOLD, Math.floor(draft.confidence_pct / 2)),
  };
}

/** Hasta `maxIterations` rondas de actor + critic. El bucle siempre termina: en la última, needs_iteration es synthesize. */
export async function runBoss(actor: Actor, critic: Critic, maxIterations: number): Promise<{ result: EstimationResult; trace: BossTrace }> {
  if (maxIterations < 1) throw new Error("maxIterations tiene que ser al menos 1");
  const iterations: AcbIteration[] = [];
  let feedback: CriticFeedback | null = null;
  for (let iteration = 0; ; iteration++) {
    const draft = await actor(feedback);
    const review = await critic(draft);
    const decision = decide(review, maxIterations - iteration - 1);
    iterations.push({
      iteration,
      decision_after: decision,
      critic_verdict: review.verdict,
      critic_confidence: review.confidence_in_review,
      issue_summary: review.issues.slice(0, 5).map(({ severity, category, field_path }) => `[${severity}] ${category} @ ${field_path}`),
    });
    log("info", "boss_iteration", { iteration, decision, verdict: review.verdict, issues: review.issues.length });
    if (decision === "iterate") {
      feedback = review;
      continue;
    }
    const trace = { iterations, final_decision: decision, iterations_run: iteration + 1 };
    return { result: decision === "accept" ? draft : synthesize(draft, review), trace };
  }
}
