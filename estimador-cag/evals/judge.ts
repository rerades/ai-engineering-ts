/**
 * La cima de la pirámide de tests: un LLM puntúa lo que las métricas deterministas no ven (fidelidad a la
 * transcripción, cobertura, coherencia de las fases, utilidad), al estilo de GEval: criterios, pasos y una nota de 0
 * a 10 con el razonamiento delante. Es caro y ruidoso, así que va aparte y solo con `pnpm eval --llm-judge`.
 */

import { z } from "zod";

import { renderJudgePrompt } from "../app/prompts/loader.ts";
import type { EstimationResult } from "../app/schemas.ts";
import type { Provider } from "../app/services/providers.ts";
import { streamStructured } from "../app/services/structured.ts";
import type { GoldenCase, MetricResult } from "./metrics.ts";

// reasoning va antes que score: el modelo genera de izquierda a derecha y así razona antes de puntuar.
export const JudgeVerdict = z.object({ reasoning: z.string().min(1).max(2000), score: z.number().int().min(0).max(10) });

/** 7 de 10: "defectos menores que no cambian ninguna decisión", según la escala del prompt. */
export const JUDGE_PASS_SCORE = 7;
const JUDGE_MAX_ATTEMPTS = 3;
const NAME = "llm_judge";

export type Judge = (golden: GoldenCase, result: EstimationResult) => Promise<MetricResult>;

/**
 * Un caso fuera de alcance no se juzga: su respuesta es el sobre fijo de enforceScope y ya lo mira cost_bounds. Si
 * el juez falla (red, esquema), la métrica falla con el motivo y el resto de la fila se conserva.
 */
export function llmJudge(provider: Provider): Judge {
  return async (golden, result) => {
    if (golden.expected_out_of_scope) return { name: NAME, score: 1, passed: true, details: "skipped — case is out-of-scope by design" };
    const prompt = renderJudgePrompt({ ...golden, result });
    try {
      for await (const event of streamStructured(
        provider,
        { system: prompt.system, messages: [{ role: "user", content: prompt.user }] },
        JudgeVerdict,
        JUDGE_MAX_ATTEMPTS,
      )) {
        if (event.kind !== "result") continue;
        const { score, reasoning } = event.value;
        return { name: NAME, score: score / 10, passed: score >= JUDGE_PASS_SCORE, details: `${score}/10: ${reasoning}` };
      }
      throw new Error("el juez no devolvió resultado");
    } catch (error) {
      return { name: NAME, score: 0, passed: false, details: `judge failed: ${error instanceof Error ? error.message : String(error)}`.slice(0, 400) };
    }
  };
}
