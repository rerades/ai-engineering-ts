import { createHash } from "node:crypto";

import { appendAttachments } from "../attachments.ts";
import type { SemanticCache } from "../cache/semantic.ts";
import { MemoryStore, type Store } from "../cache/store.ts";
import type { Settings } from "../config.ts";
import { checkInput, type Moderate } from "../guardrails/input.ts";
import { enforceScope } from "../guardrails/output.ts";
import { errorMessage, log } from "../log.ts";
import { type CallRole, observeTurn, recordCall, withoutWire } from "../observe.ts";
import type { z } from "zod";

import {
  PROMPT_VERSIONS,
  type RenderedPrompt,
  renderEstimationPrompt,
  renderConversationSummaryPrompt,
  renderCriticPrompt,
  renderMetadataExtractionPrompt,
  SESSION_PROMPT_VERSION,
} from "../prompts/loader.ts";
import {
  type BossTrace,
  type CacheKind,
  CriticFeedback,
  EstimationResult,
  type EstimationRequest,
  LOW_CONFIDENCE_THRESHOLD,
  SessionEstimationResult,
} from "../schemas.ts";
import {
  ConversationSummary,
  detectAnchors,
  EMPTY_METADATA,
  isEmpty,
  mergeMetadata,
  ProjectMetadata,
  resolveTier,
  type Session,
  type Tier,
  type Turn,
} from "../sessions.ts";
import { type Actor, runBoss } from "./boss.ts";
import type { ChatPrompt, Completion, Provider } from "./providers.ts";
import { type StructuredEvent, StructuredOutputError, streamStructured } from "./structured.ts";

// El extractor de project_metadata y el resumidor son extras: si no validan pronto, se queda lo que había.
const METADATA_MAX_ATTEMPTS = 2;
const SUMMARY_MAX_ATTEMPTS = 2;
// Como max_retries=3 del Critic en la versión Python. Si no valida, el turno sigue con el borrador del actor.
const CRITIC_MAX_ATTEMPTS = 3;

/** El resultado validado, la versión del prompt que lo generó y de qué caché salió (null = del LLM). */
export type Estimation = { readonly result: EstimationResult; readonly promptVersion: string; readonly cached: CacheKind | null };

export type EstimationStreamItem =
  | { readonly kind: "partial"; readonly value: unknown }
  | { readonly kind: "retry"; readonly attempt: number; readonly maxAttempts: number; readonly errors: string[] }
  | { readonly kind: "done"; readonly estimation: Estimation };

/**
 * Un turno de una sesión: el formulario, la transcripción y el texto de los adjuntos, que se añade a ella. `tier`,
 * si quien llama lo elige; sin él, lo deciden las reglas de resolveTier.
 */
export type SessionTurn = Omit<EstimationRequest, "description" | "reference_projects"> & {
  readonly transcript: string;
  readonly attachments: readonly { readonly filename: string; readonly text: string }[];
  readonly tier?: Tier;
};

/** `version` elige la carpeta de app/prompts/estimation/; sin ella se usa PROMPT_VERSION. */
export type Estimator = {
  /**
   * Los guardarraíles de entrada sobre todo el texto libre de la petición. Lanza InputGuardrailViolation.
   * Va aparte de generar para que el router pueda responder 400 antes de abrir el SSE.
   */
  checkInput(request: EstimationRequest): Promise<void>;
  /** El prompt que recibiría el modelo para esta petición. */
  renderPrompt(request: EstimationRequest, version?: string): RenderedPrompt;
  /** Lo mismo que streamEstimation, pero solo el resultado final. */
  generateEstimation(request: EstimationRequest, version?: string): Promise<Estimation>;
  /**
   * Emite el objeto parcial a medida que llega, un retry por cada respuesta que no validó y, como último
   * elemento, la Estimation. En un hit de caché no se llama al LLM y solo sale la Estimation.
   */
  streamEstimation(request: EstimationRequest, version?: string): AsyncGenerator<EstimationStreamItem>;
  /**
   * Un turno de una sesión, con el prompt SESSION_PROMPT_VERSION: guardarraíles de entrada, el tier del turno,
   * estimación con el historial, el resumen, los metadatos y el tier, y después un segundo LLM que actualiza project_metadata y, si un
   * turno normal salió de la ventana, un tercero que lo integra en el resumen. Añade el turno al historial y
   * cambia los metadatos, el resumen y el tier de la sesión. Solo el primer turno usa las cachés: los demás dependen
   * de la conversación.
   */
  estimateTurn(session: Session, turn: SessionTurn): Promise<Estimation>;
  /**
   * El mismo turno con Actor-Critic-Boss y sin cachés: el actor estima, un Critic lo audita y el Boss acepta, le
   * devuelve al actor lo que marcó (hasta BOSS_MAX_ITERATIONS rondas) o se queda con el último borrador y sus
   * salvedades. Al historial solo va el resultado final, con el prompt sin feedback: los borradores no existen para
   * la conversación. `acb` cuenta qué pasó en cada ronda.
   */
  estimateTurnWithAcb(session: Session, turn: SessionTurn): Promise<Estimation & { readonly acb: BossTrace }>;
};

/**
 * Lo que la caché semántica necesita de la petición: el texto que se embebe, los selects y lo que cambia la
 * respuesta sin embeberse (proyectos de referencia o adjuntos), que entra en el bucket por hash.
 */
type CacheQuery = {
  readonly text: string;
  readonly form: Pick<EstimationRequest, "project_type" | "detail_level" | "output_format">;
  readonly extra: unknown;
};

/** Si una caché acierta, su resultado; si no, cómo guardar en las dos la respuesta nueva, ya validada. */
type CacheLookup =
  | { readonly hit: { readonly result: EstimationResult; readonly kind: CacheKind } }
  | { readonly hit: null; save(result: EstimationResult): Promise<void> };

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

async function finalValue<T>(events: AsyncGenerator<StructuredEvent<T>>): Promise<T> {
  for await (const event of events) if (event.kind === "result") return event.value;
  throw new Error("streamStructured terminó sin resultado");
}

/**
 * enforceScope solo ve el resultado final; los parciales salen antes. Como confidence_pct va antes que las
 * fases en el esquema, en cuanto llega por debajo del umbral se dejan de enviar fases e importes.
 */
function hideOutOfScopeBudget(partial: unknown): unknown {
  if (typeof partial !== "object" || partial === null) return partial;
  const { confidence_pct, phases, total_hours, total_cost_eur, duration_weeks, ...rest } = partial as Record<string, unknown>;
  if (typeof confidence_pct !== "number" || confidence_pct >= LOW_CONFIDENCE_THRESHOLD) return partial;
  return { ...rest, confidence_pct };
}

export function createEstimator({
  settings,
  provider,
  criticProvider = provider,
  moderate,
  store = new MemoryStore(),
  semanticCache,
}: {
  settings: Settings;
  provider: Provider;
  /** El del Critic (CRITIC_MODEL). Sin él, el mismo que estima. */
  criticProvider?: Provider;
  /** Sin ella no se modera (no hay OPENAI_MODERATION_API_KEY). */
  moderate?: Moderate;
  /** Donde vive la caché exacta. Sin REDIS_URL, la memoria del proceso. */
  store?: Store;
  /** Sin ella no hay caché semántica (no hay OPENAI_API_KEY para los embeddings). */
  semanticCache?: SemanticCache;
}): Estimator {
  if (!PROMPT_VERSIONS.includes(settings.promptVersion)) {
    throw new Error(`PROMPT_VERSION=${settings.promptVersion} no existe; versiones: ${PROMPT_VERSIONS.join(", ")}`);
  }
  const renderPrompt = (request: EstimationRequest, version = settings.promptVersion) => renderEstimationPrompt(request, version);

  const elapsedMs = (started: number) => Math.round(performance.now() - started);

  /**
   * streamStructured con un llm_call en el log y un CallRecord en el turno (app/observe.ts) por intento, válido o no
   * (todos se pagan); `context` va en cada línea.
   */
  async function* structuredCall<T>(
    role: CallRole,
    chat: ChatPrompt,
    schema: z.ZodType<T>,
    maxAttempts: number,
    context: Record<string, unknown>,
    using = provider,
  ): AsyncGenerator<StructuredEvent<T>> {
    const started = performance.now();
    const logAttempt = (attempt: number, valid: boolean, completion: Completion, errors?: string[]) => {
      recordCall({
        role,
        attempt,
        provider: completion.provider,
        model: completion.model,
        prompt_tokens: completion.inputTokens,
        completion_tokens: completion.outputTokens,
        cost_usd: completion.costUsd,
        ...withoutWire(completion.wire),
      });
      log("info", "llm_call", {
        ...context,
        attempt,
        valid,
        provider: completion.provider,
        model: completion.model,
        input_tokens: completion.inputTokens,
        output_tokens: completion.outputTokens,
        cost_usd: completion.costUsd,
        latency_ms: elapsedMs(started),
        cache_hit: false,
        ...(errors && { errors }), // por qué no validó: cada reintento se paga
      });
    };
    try {
      for await (const event of streamStructured(using, chat, schema, maxAttempts)) {
        if (event.kind === "retry") logAttempt(event.attempt, false, event.completion, event.errors);
        else if (event.kind === "result") logAttempt(event.attempts, true, event.completion);
        yield event;
      }
    } catch (error) {
      if (error instanceof StructuredOutputError) logAttempt(maxAttempts, false, error.completion);
      log("error", "llm_call_failed", { ...context, provider: using.label, latency_ms: elapsedMs(started), error: errorMessage(error) });
      throw error;
    }
  }

  /** Lo que hay en una caché, si sigue cumpliendo el esquema; una entrada rota (o de otro esquema) es un fallo. */
  function parseCached(raw: string | null, kind: CacheKind): EstimationResult | null {
    if (raw === null) return null;
    try {
      return EstimationResult.parse(JSON.parse(raw));
    } catch (error) {
      log("warning", "cache_entry_invalid", { cache: kind, error: errorMessage(error) });
      return null;
    }
  }

  /**
   * Las dos cachés, en orden: la exacta (sin coste) y, si falla, la semántica (un embedding). Va después de los
   * guardarraíles de entrada: un texto rechazado no puede salir de la caché. Ningún fallo de Redis ni del
   * embedding llega a la petición: cuenta como fallo de caché.
   */
  async function lookupCaches(prompt: RenderedPrompt, { text, form, extra }: CacheQuery, context: Record<string, unknown>): Promise<CacheLookup> {
    const started = performance.now();
    const { provider: llmProvider, model } = settings.primary;
    // Exacta: [proveedor, modelo, system, user] del principal. El prompt renderizado ya lleva la versión y todo
    // el formulario. Una respuesta del respaldo se guarda con la misma clave: es la respuesta a esta petición.
    const key = `exact:${sha256(JSON.stringify([llmProvider, model, prompt.system, prompt.user]))}`;
    let raw: string | null = null;
    try {
      raw = await store.get(key);
    } catch (error) {
      log("warning", "exact_cache_failed", { error: errorMessage(error) });
    }
    const exact = parseCached(raw, "exact");

    // Semántica: solo se embebe `text`; todo lo demás que cambia la respuesta va al bucket.
    const semantic = exact
      ? undefined
      : await semanticCache?.lookup(text, {
          prompt_version: prompt.version,
          llm: `${llmProvider}:${model}`,
          project_type: form.project_type,
          detail_level: form.detail_level,
          output_format: form.output_format,
          extra: sha256(JSON.stringify(extra ?? [])).slice(0, 16),
        });
    const result = exact ?? parseCached(semantic?.hit ?? null, "semantic");
    if (result) {
      const kind = exact ? "exact" : "semantic";
      // cost_usd es el del LLM, que no se llamó; el embedding de la semántica queda en su propia línea.
      log("info", "llm_call", { ...context, cost_usd: 0, latency_ms: elapsedMs(started), cache_hit: true, cache: kind });
      return { hit: { result, kind } };
    }
    return {
      hit: null,
      async save(result) {
        const value = JSON.stringify(result);
        const writeExact = store.set(key, value, settings.cacheTtlSeconds).catch((error: unknown) => {
          log("warning", "exact_cache_write_failed", { error: errorMessage(error) });
        });
        await Promise.all([writeExact, semantic?.save(value)]);
      },
    };
  }

  async function* streamEstimation(request: EstimationRequest, version?: string): AsyncGenerator<EstimationStreamItem> {
    const prompt = renderPrompt(request, version);
    const context = { prompt_version: prompt.version, prompt_hash: prompt.hash };

    const cache = await lookupCaches(prompt, { text: request.description, form: request, extra: request.reference_projects }, context);
    if (cache.hit) {
      yield { kind: "done", estimation: { result: cache.hit.result, promptVersion: prompt.version, cached: cache.hit.kind } };
      return;
    }

    const chat = { system: prompt.system, messages: [{ role: "user" as const, content: prompt.user }] };
    for await (const event of structuredCall("estimator", chat, EstimationResult, settings.structuredMaxAttempts, context)) {
      if (event.kind === "partial") {
        yield { kind: "partial", value: hideOutOfScopeBudget(event.value) };
      } else if (event.kind === "retry") {
        yield { kind: "retry", attempt: event.attempt, maxAttempts: event.maxAttempts, errors: event.errors };
      } else {
        const result = enforceScope(event.value);
        await cache.save(result); // lo último: solo entra lo que validó y ya pasó por enforceScope
        yield { kind: "done", estimation: { result, promptVersion: prompt.version, cached: null } };
      }
    }
  }

  /** Lo que el último turno añade a project_metadata. Si el extractor falla, el turno sigue con los metadatos de antes. */
  async function updateMetadata(session: Session, transcript: string, result: EstimationResult): Promise<ProjectMetadata> {
    const previous = session.metadata;
    const prompt = renderMetadataExtractionPrompt({ previous, transcript, result });
    const chat = { system: prompt.system, messages: [{ role: "user" as const, content: prompt.user }] };
    const context = { session_id: session.id, prompt_version: prompt.version, prompt_hash: prompt.hash };
    try {
      const merged = mergeMetadata(previous, await finalValue(structuredCall("metadata", chat, ProjectMetadata, METADATA_MAX_ATTEMPTS, context)));
      log("info", "metadata_updated", { session_id: session.id, ...merged });
      return merged;
    } catch (error) {
      log("warning", "metadata_extraction_failed", { session_id: session.id, error: errorMessage(error) });
      return previous;
    }
  }

  /**
   * El resumen acumulado con los turnos que acaban de salir de la ventana. Si el resumidor falla, se queda el
   * resumen anterior y el detalle de esos turnos se pierde: ya no están en la ventana ni en el resumen.
   */
  async function summarize(session: Session, evicted: readonly Turn[]): Promise<string | null> {
    const previous = session.history.summary;
    const prompt = renderConversationSummaryPrompt({ previous, turns: evicted });
    const chat = { system: prompt.system, messages: [{ role: "user" as const, content: prompt.user }] };
    const context = { session_id: session.id, prompt_version: prompt.version, prompt_hash: prompt.hash, evicted_turns: evicted.length };
    try {
      const { summary } = await finalValue(structuredCall("summarizer", chat, ConversationSummary, SUMMARY_MAX_ATTEMPTS, context));
      log("info", "summary_updated", { ...context, previous_chars: previous?.length ?? 0, summary_chars: summary.length });
      return summary;
    } catch (error) {
      log("warning", "summary_failed", { ...context, lost_turns: evicted.length, error: errorMessage(error) });
      return previous;
    }
  }

  /**
   * Lo que va antes de estimar un turno: los guardarraíles de entrada (también sobre los adjuntos, que acaban en el
   * prompt), el tier y el prompt. `render` lo rehace con el feedback del Critic, para Actor-Critic-Boss.
   */
  async function startTurn(session: Session, { transcript, attachments, tier: override, ...form }: SessionTurn) {
    const description = appendAttachments(transcript, attachments);
    await checkInput(description, moderate, settings.guardrailsLogOnly);
    const { history } = session;
    // window_only (brazo de control): el modelo no ve la memoria, aunque se siga calculando.
    const ablated = settings.memoryAblation === "window_only";
    const metadata = ablated ? EMPTY_METADATA : session.metadata;
    // Con los metadatos de antes del turno: los de este aún no se han extraído.
    const tier = resolveTier(description, metadata, override);
    const render = (feedback: CriticFeedback | null = null) =>
      renderEstimationPrompt({ ...form, description }, SESSION_PROMPT_VERSION, metadata, ablated ? null : history.summary, tier.tier, feedback);
    const prompt = render();
    const context = {
      tier: tier.tier,
      tier_rule: tier.rule,
      session_id: session.id,
      prompt_version: prompt.version,
      prompt_hash: prompt.hash,
      history_turns: history.turns.length,
      history_anchors: history.anchors.length,
      summary_chars: history.summary?.length ?? 0,
      metadata_empty: isEmpty(session.metadata),
    };
    // El prompt de las sesiones fija cuántas fases van por nivel de detalle: si no las cumple, se reintenta.
    return { transcript, description, form, tier, prompt, render, context, schema: SessionEstimationResult[form.detail_level] };
  }

  /**
   * Guarda el turno con su resultado y actualiza los metadatos, el resumen y el tier de la sesión. Las anclas se
   * buscan en lo que escribió el cliente, no en el prompt: el texto de la plantilla podría cumplir alguna regla y los
   * adjuntos anclarían documentos enteros.
   */
  async function finishTurn(session: Session, { transcript, description, prompt, tier }: Awaited<ReturnType<typeof startTurn>>, result: EstimationResult) {
    const { history } = session;
    const evicted = history.append({ user: prompt.user, result, transcript: description, anchor: detectAnchors(transcript) });
    // Las dos llamadas extra no dependen la una de la otra y ninguna lanza: van a la vez.
    const [metadata, summary] = await Promise.all([
      updateMetadata(session, description, result),
      evicted.length > 0 ? summarize(session, evicted) : history.summary,
    ]);
    session.metadata = metadata;
    history.summary = summary;
    session.tier = tier;
  }

  /**
   * El Critic: audita un borrador sin tocar la sesión ni decidir nada. Si falla o no valida, cuenta como accept con
   * confianza 0: el turno sigue con el borrador del actor en vez de responder un error.
   */
  async function critique(context: Record<string, unknown>, input: Parameters<typeof renderCriticPrompt>[0]): Promise<CriticFeedback> {
    const prompt = renderCriticPrompt(input);
    const chat = { system: prompt.system, messages: [{ role: "user" as const, content: prompt.user }] };
    const criticContext = { ...context, prompt_version: prompt.version, prompt_hash: prompt.hash, acb_role: "critic" };
    try {
      const feedback = await finalValue(structuredCall("critic", chat, CriticFeedback, CRITIC_MAX_ATTEMPTS, criticContext, criticProvider));
      const { verdict, issues, confidence_in_review: confidence } = feedback;
      log("info", "critic_completed", { session_id: context.session_id, verdict, issue_count: issues.length, confidence });
      return feedback;
    } catch (error) {
      log("warning", "critic_failed_fallback_accept", { session_id: context.session_id, error: errorMessage(error) });
      return { verdict: "accept", issues: [], confidence_in_review: 0 };
    }
  }

  return {
    renderPrompt,

    // La descripción y el texto de los proyectos de referencia: los dos acaban en el prompt.
    checkInput: ({ description, reference_projects }) =>
      checkInput([description, ...(reference_projects ?? []).flatMap(({ name, summary }) => [name, summary])].join("\n"), moderate, settings.guardrailsLogOnly),

    streamEstimation,

    // ponytail: dos turnos a la vez en la misma sesión leen el mismo historial y se pisan al guardar; el cliente
    // no deja enviar otro hasta que llega la respuesta. Serializar por sesión si hay otros clientes.
    // observeTurn: cada turno con su propio ámbito de llamadas y un turn_observed al acabar.
    estimateTurn: (session, turn) =>
      observeTurn(session, turn, async () => {
        const started = await startTurn(session, turn);
        const { prompt, context, tier } = started;
        const { history } = session;
        // Sin historial ni metadatos, el modelo recibiría lo mismo que con /estimate (system y un solo user), así
        // que la respuesta solo depende del formulario y del tier, y puede salir de las cachés. Con la versión de las
        // sesiones en el bucket no se mezcla con /estimate (v3). Se embebe la transcripción; los adjuntos y el tier van
        // al bucket, como los proyectos de referencia. Desde el segundo turno la respuesta depende de la conversación: sin
        // caché. Una ventana vacía basta: la ventana nunca se vacía, así que tampoco hay anclados ni resumen.
        const firstTurn = history.turns.length === 0 && isEmpty(session.metadata);
        const cache = firstTurn
          ? await lookupCaches(prompt, { text: turn.transcript, form: started.form, extra: { attachments: turn.attachments, tier: tier.tier } }, context)
          : undefined;

        let result: EstimationResult;
        let cached: CacheKind | null = null;
        if (cache?.hit) {
          ({ result, kind: cached } = cache.hit);
        } else {
          const chat = history.toChatPrompt(prompt.system, prompt.user, settings.memoryAblation !== "window_only");
          result = enforceScope(await finalValue(structuredCall("estimator", chat, started.schema, settings.structuredMaxAttempts, context)));
          await cache?.save(result);
        }
        // Lo que salió de la caché también es la respuesta de esta conversación: entra al historial y a los metadatos.
        await finishTurn(session, started, result);
        return { result, promptVersion: prompt.version, cached };
      }),

    estimateTurnWithAcb: (session, turn) =>
      observeTurn(session, turn, async () => {
        const started = await startTurn(session, turn);
        const { context, description, form, tier } = started;
        log("info", "acb_turn", { ...context, transcript_chars: description.length, max_iterations: settings.bossMaxIterations });
        const actor: Actor = async (feedback) => {
          const prompt = feedback ? started.render(feedback) : started.prompt;
          const chat = session.history.toChatPrompt(prompt.system, prompt.user, settings.memoryAblation !== "window_only");
          const actorContext = { ...context, prompt_hash: prompt.hash, acb_role: "actor" };
          const draft = enforceScope(await finalValue(structuredCall("estimator", chat, started.schema, settings.structuredMaxAttempts, actorContext)));
          log("info", "acb_actor_draft", {
            session_id: session.id,
            with_critic_feedback: feedback !== null,
            issues_in_feedback: feedback?.issues.length ?? 0,
            confidence_pct: draft.confidence_pct,
            total_cost_eur: draft.total_cost_eur,
          });
          return draft;
        };
        const critic = (draft: EstimationResult) =>
          critique(context, { transcript: description, metadata: session.metadata, tier: tier.tier, detail_level: form.detail_level, result: draft });
        const { result, trace } = await runBoss(actor, critic, settings.bossMaxIterations);
        await finishTurn(session, started, result);
        return { result, promptVersion: started.prompt.version, cached: null, acb: trace };
      }),

    async generateEstimation(request, version) {
      for await (const item of streamEstimation(request, version)) if (item.kind === "done") return item.estimation;
      throw new Error("El stream de la estimación terminó sin resultado");
    },
  };
}
