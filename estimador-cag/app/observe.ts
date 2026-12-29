/**
 * Lo que cuesta y tarda cada turno de una sesión, llamada a llamada (el stress test de la sesión 6).
 *
 * Cada llamada al LLM o a los embeddings deja un CallRecord en el ámbito de su turno: un AsyncLocalStorage que abre
 * observeTurn. Dos turnos a la vez (una ráfaga) tienen cada uno su lista, sin estado compartido. Al acabar el turno,
 * sus llamadas se agregan en un TurnObserved, que va al log (`turn_observed`) y a GET /sessions/{id}.
 */

import { AsyncLocalStorage } from "node:async_hooks";
import { createHash } from "node:crypto";

import { z } from "@hono/zod-openapi";

import { appendAttachments } from "./attachments.ts";
import { errorMessage, log } from "./log.ts";
import { type Session, Tier } from "./sessions.ts";

export const CallRole = z.enum(["estimator", "metadata", "summarizer", "critic", "embedding"]).openapi("CallRole");
export type CallRole = z.infer<typeof CallRole>;

/** Una petición al proveedor. Lo que el proveedor no informa (o un proveedor falso no simula) es null. */
export const CallRecord = z
  .object({
    role: CallRole,
    attempt: z.number().int().openapi({ description: "El intento de salida estructurada (1 = el primero); cada reintento se paga" }),
    provider: z.string(),
    model: z.string(),
    http_status: z.number().int().nullable(),
    started_at: z.string().nullable(),
    ended_at: z.string().nullable(),
    latency_ms: z.number().nullable(),
    prompt_chars: z.number().int().nullable().openapi({ description: "Caracteres de los mensajes serializados tal como se enviaron" }),
    prompt_sha256: z.string().nullable(),
    prompt_tokens: z.number().nullable(),
    completion_tokens: z.number().nullable(),
    cached_tokens: z.number().nullable().openapi({ description: "prompt_tokens_details.cached_tokens (OpenAI) o cache_read_input_tokens (Anthropic)" }),
    cost_usd: z.number().nullable().openapi({ description: "El que informa el proveedor (OpenRouter: usage.cost); null si no lo informa" }),
    rate_limit: z.record(z.string(), z.string()).nullable().openapi({ description: "Las cabeceras x-ratelimit-* y anthropic-ratelimit-* de la respuesta" }),
    raw_usage: z.unknown().openapi({ description: "El objeto usage del proveedor, sin tocar" }),
  })
  .openapi("CallRecord");
export type CallRecord = z.infer<typeof CallRecord>;

/** La parte de un CallRecord que solo conoce quien hace la petición HTTP. */
export type Wire = Pick<
  CallRecord,
  "http_status" | "started_at" | "ended_at" | "latency_ms" | "prompt_chars" | "prompt_sha256" | "cached_tokens" | "rate_limit" | "raw_usage"
>;

export const CacheHitKind = z.enum(["none", "exact", "semantic"]);

/** Un turno de una sesión, agregado: los 13 campos del ejercicio, el desglose por rol y cada llamada. */
export const TurnObserved = z
  .object({
    turn_index: z.number().int().openapi({ description: "1 = el primer turno de la sesión; cuenta también los que fallaron" }),
    session_id: z.string(),
    enriched_transcript_chars: z.number().int().openapi({ description: "La transcripción con el texto de los adjuntos" }),
    attachments_total_chars: z.number().int(),
    messages_in_window: z.number().int().openapi({ description: "Mensajes (user + assistant) en la ventana tras el turno" }),
    anchors_count: z.number().int(),
    summary_chars: z.number().int(),
    tokens_in: z.number(),
    tokens_out: z.number(),
    cost_usd: z.number().openapi({ description: "La suma de los cost_usd informados; mirar cost_complete" }),
    latency_ms: z.number().openapi({ description: "Tiempo de pared del turno entero, de los guardarraíles a la respuesta" }),
    cache_hit_kind: CacheHitKind,
    last_resolved_tier: Tier.nullable(),
    calls_per_turn: z.number().int(),
    cost_by_role: z.partialRecord(CallRole, z.number()),
    cost_complete: z.boolean().openapi({ description: "false si alguna llamada no informó su coste: cost_usd se queda corto" }),
    error: z.string().nullable().openapi({ description: "Por qué falló el turno; null si respondió" }),
    calls: z.array(CallRecord),
  })
  .openapi("TurnObserved");
export type TurnObserved = z.infer<typeof TurnObserved>;

const turnCalls = new AsyncLocalStorage<CallRecord[]>();

/** Fuera de un turno de sesión (/estimate) no hay ámbito y no se guarda nada. */
export function recordCall(call: CallRecord): void {
  turnCalls.getStore()?.push(call);
}

const RATE_LIMIT_HEADER = /^(?:x-|anthropic-)ratelimit-/;

/**
 * Empieza a cronometrar una petición. `sent` es lo que se serializa al cuerpo (los mensajes): de ahí salen
 * prompt_chars y prompt_sha256. Lo que devuelve cierra la medida con la respuesta HTTP y el usage.
 */
export function startWire(sent: unknown) {
  const body = JSON.stringify(sent);
  const startedAt = new Date();
  const started = performance.now();
  return (response: Response | undefined, rawUsage: unknown, cachedTokens: number | null | undefined): Wire => {
    const rateLimit = Object.fromEntries([...(response?.headers ?? [])].filter(([name]) => RATE_LIMIT_HEADER.test(name)));
    return {
      http_status: response?.status ?? null,
      started_at: startedAt.toISOString(),
      ended_at: new Date().toISOString(),
      latency_ms: Math.round(performance.now() - started),
      prompt_chars: body.length,
      prompt_sha256: createHash("sha256").update(body).digest("hex"),
      cached_tokens: cachedTokens ?? null,
      rate_limit: Object.keys(rateLimit).length > 0 ? rateLimit : null,
      raw_usage: rawUsage ?? null,
    };
  };
}

const NO_WIRE: Wire = {
  http_status: null,
  started_at: null,
  ended_at: null,
  latency_ms: null,
  prompt_chars: null,
  prompt_sha256: null,
  cached_tokens: null,
  rate_limit: null,
  raw_usage: null,
};
export const withoutWire = (wire: Wire | undefined): Wire => wire ?? NO_WIRE;

type TurnInput = { readonly transcript: string; readonly attachments: readonly { readonly filename: string; readonly text: string }[] };

/**
 * Corre un turno con su propio ámbito de llamadas y, al acabar (bien o mal), deja su TurnObserved en el log y en
 * `session.lastObserved`. Lo que lee de la sesión es su estado después del turno.
 */
export async function observeTurn<E extends { readonly cached: "exact" | "semantic" | null }>(
  session: Session,
  turn: TurnInput,
  run: () => Promise<E>,
): Promise<E> {
  const calls: CallRecord[] = [];
  const started = performance.now();
  const finish = (cached: E["cached"], error: string | null) => {
    const costs = calls.map(({ cost_usd }) => cost_usd);
    const costByRole: Partial<Record<CallRole, number>> = {};
    for (const { role, cost_usd } of calls) costByRole[role] = (costByRole[role] ?? 0) + (cost_usd ?? 0);
    const { history } = session;
    const observed: TurnObserved = {
      turn_index: (session.lastObserved?.turn_index ?? 0) + 1,
      session_id: session.id,
      enriched_transcript_chars: appendAttachments(turn.transcript, turn.attachments).length,
      attachments_total_chars: turn.attachments.reduce((total, { text }) => total + text.length, 0),
      messages_in_window: history.turns.length * 2,
      anchors_count: history.anchors.length,
      summary_chars: history.summary?.length ?? 0,
      tokens_in: calls.reduce((total, { prompt_tokens }) => total + (prompt_tokens ?? 0), 0),
      tokens_out: calls.reduce((total, { completion_tokens }) => total + (completion_tokens ?? 0), 0),
      cost_usd: costs.reduce<number>((total, cost) => total + (cost ?? 0), 0),
      latency_ms: Math.round(performance.now() - started),
      cache_hit_kind: cached ?? "none",
      last_resolved_tier: error ? null : (session.tier?.tier ?? null),
      calls_per_turn: calls.length,
      cost_by_role: costByRole,
      cost_complete: costs.every((cost) => cost !== null),
      error,
      calls,
    };
    session.lastObserved = observed;
    log(error ? "warning" : "info", "turn_observed", observed);
  };
  try {
    const estimation = await turnCalls.run(calls, run);
    finish(estimation.cached, null);
    return estimation;
  } catch (error) {
    finish(null, errorMessage(error));
    throw error;
  }
}
