/**
 * Guardarraíl de salida: un filtro, no un error. El refine de EstimationResult ya obliga a que una
 * respuesta con poca confianza empiece por "Out of scope:"; lo que no obliga es a dejar de estimar.
 * Un modelo puede decir "fuera de alcance" y aun así devolver fases con horas y euros. Aquí se quitan,
 * para que nadie lea un presupuesto en algo que el propio modelo no sabe estimar.
 */

import { LOW_CONFIDENCE_THRESHOLD, type EstimationResult, type Phase } from "../schemas.ts";
import { log } from "../log.ts";

export const NOT_ESTIMATED_PHASE: Phase = {
  name: "Not estimated",
  hours: 1,
  cost_eur: 0,
  summary: "No se puede dimensionar sin más información sobre el alcance, las integraciones y el equipo.",
};

export function enforceScope(result: EstimationResult): EstimationResult {
  if (result.confidence_pct >= LOW_CONFIDENCE_THRESHOLD) return result;
  const [only, ...rest] = result.phases;
  const alreadyEmpty = rest.length === 0 && only?.name === NOT_ESTIMATED_PHASE.name && result.total_cost_eur === 0 && result.total_hours === 1;
  if (alreadyEmpty && result.duration_weeks === 1) return result;

  log("info", "enforce_scope_filtered", { confidence_pct: result.confidence_pct, phases: result.phases.length, total_cost_eur: result.total_cost_eur });
  return { ...result, phases: [NOT_ESTIMATED_PHASE], total_hours: NOT_ESTIMATED_PHASE.hours, total_cost_eur: 0, duration_weeks: 1 };
}
