import type { Settings } from "../config.ts";
import { checkInput, type Moderate } from "../guardrails/input.ts";
import { enforceScope } from "../guardrails/output.ts";
import { errorMessage, log } from "../log.ts";
import type { z } from "zod";

import {
  PROMPT_VERSIONS,
  type RenderedPrompt,
  renderEstimationPrompt,
  renderMetadataExtractionPrompt,
  SESSION_PROMPT_VERSION,
} from "../prompts/loader.ts";
import { type CacheKind, EstimationResult, type EstimationRequest, LOW_CONFIDENCE_THRESHOLD } from "../schemas.ts";
import { isEmpty, mergeMetadata, ProjectMetadata, type Session } from "../sessions.ts";
import type { ChatPrompt, Completion, Provider } from "./providers.ts";
import { type StructuredEvent, StructuredOutputError, streamStructured } from "./structured.ts";

// El extractor de project_metadata es un extra: si no valida pronto, se queda lo que había.
const METADATA_MAX_ATTEMPTS = 2;

/** El resultado validado, la versión del prompt que lo generó y de qué caché salió (null = del LLM). */
export type Estimation = { readonly result: EstimationResult; readonly promptVersion: string; readonly cached: CacheKind | null };

export type EstimationStreamItem =
  | { readonly kind: "partial"; readonly value: unknown }
  | { readonly kind: "retry"; readonly attempt: number; readonly maxAttempts: number; readonly errors: string[] }
  | { readonly kind: "done"; readonly estimation: Estimation };

/** Un turno de una sesión: el formulario con la transcripción (y el texto de los adjuntos ya añadido) como descripción. */
export type SessionTurn = Omit<EstimationRequest, "description" | "reference_projects"> & { readonly transcript: string };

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
   * Un turno de una sesión, con el prompt SESSION_PROMPT_VERSION: guardarraíles de entrada, estimación con el
   * historial y los metadatos, y después un segundo LLM que actualiza project_metadata. Añade el turno al
   * historial y cambia los metadatos de la sesión. Sin caché: la respuesta depende de la conversación.
   */
  estimateTurn(session: Session, turn: SessionTurn): Promise<Estimation>;
};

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
  moderate,
}: {
  settings: Settings;
  provider: Provider;
  /** Sin ella no se modera (no hay OPENAI_MODERATION_API_KEY). */
  moderate?: Moderate;
}): Estimator {
  if (!PROMPT_VERSIONS.includes(settings.promptVersion)) {
    throw new Error(`PROMPT_VERSION=${settings.promptVersion} no existe; versiones: ${PROMPT_VERSIONS.join(", ")}`);
  }
  const renderPrompt = (request: EstimationRequest, version = settings.promptVersion) => renderEstimationPrompt(request, version);

  // Caché exact-match: [proveedor, modelo, system, user] del principal serializado -> resultado validado. El
  // prompt renderizado ya contiene la versión y los cuatro campos del formulario. Una respuesta del respaldo
  // se guarda con la misma clave: es la respuesta a esta petición, la sirva quien la sirva.
  // ponytail: en memoria y sin límite, una por proceso; pasar a LRU con tamaño o a Redis si crece o hay que compartirla.
  const cache = new Map<string, EstimationResult>();

  const cacheKey = ({ system, user }: RenderedPrompt) => JSON.stringify([settings.primary.provider, settings.primary.model, system, user]);

  const elapsedMs = (started: number) => Math.round(performance.now() - started);

  /** streamStructured con un llm_call en el log por intento, válido o no (todos se pagan); `context` va en cada línea. */
  async function* structuredCall<T>(
    chat: ChatPrompt,
    schema: z.ZodType<T>,
    maxAttempts: number,
    context: Record<string, unknown>,
  ): AsyncGenerator<StructuredEvent<T>> {
    const started = performance.now();
    const logAttempt = (attempt: number, valid: boolean, completion: Completion) =>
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
      });
    try {
      for await (const event of streamStructured(provider, chat, schema, maxAttempts)) {
        if (event.kind === "retry") logAttempt(event.attempt, false, event.completion);
        else if (event.kind === "result") logAttempt(event.attempts, true, event.completion);
        yield event;
      }
    } catch (error) {
      if (error instanceof StructuredOutputError) logAttempt(maxAttempts, false, error.completion);
      log("error", "llm_call_failed", { ...context, provider: provider.label, latency_ms: elapsedMs(started), error: errorMessage(error) });
      throw error;
    }
  }

  async function* streamEstimation(request: EstimationRequest, version?: string): AsyncGenerator<EstimationStreamItem> {
    const started = performance.now();
    const prompt = renderPrompt(request, version);
    const key = cacheKey(prompt);
    const context = { prompt_version: prompt.version, prompt_hash: prompt.hash };

    const cached = cache.get(key);
    if (cached) {
      // el coste es el de esta petición, que no llamó al LLM
      log("info", "llm_call", { ...context, cost_usd: 0, latency_ms: elapsedMs(started), cache_hit: true });
      yield { kind: "done", estimation: { result: cached, promptVersion: prompt.version, cached: "exact" } };
      return;
    }

    const chat = { system: prompt.system, messages: [{ role: "user" as const, content: prompt.user }] };
    for await (const event of structuredCall(chat, EstimationResult, settings.structuredMaxAttempts, context)) {
      if (event.kind === "partial") {
        yield { kind: "partial", value: hideOutOfScopeBudget(event.value) };
      } else if (event.kind === "retry") {
        yield { kind: "retry", attempt: event.attempt, maxAttempts: event.maxAttempts, errors: event.errors };
      } else {
        const result = enforceScope(event.value);
        cache.set(key, result);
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
      const merged = mergeMetadata(previous, await finalValue(structuredCall(chat, ProjectMetadata, METADATA_MAX_ATTEMPTS, context)));
      log("info", "metadata_updated", { session_id: session.id, ...merged });
      return merged;
    } catch (error) {
      log("warning", "metadata_extraction_failed", { session_id: session.id, error: errorMessage(error) });
      return previous;
    }
  }

  return {
    renderPrompt,

    // La descripción y el texto de los proyectos de referencia: los dos acaban en el prompt.
    checkInput: ({ description, reference_projects }) =>
      checkInput(
        [description, ...(reference_projects ?? []).flatMap(({ name, summary }) => [name, summary])].join("\n"),
        moderate,
        settings.guardrailsLogOnly,
      ),

    streamEstimation,

    // ponytail: dos turnos a la vez en la misma sesión leen el mismo historial y se pisan al guardar; el cliente
    // no deja enviar otro hasta que llega la respuesta. Serializar por sesión si hay otros clientes.
    async estimateTurn(session, { transcript, ...form }) {
      await checkInput(transcript, moderate, settings.guardrailsLogOnly); // los adjuntos también acaban en el prompt
      const prompt = renderEstimationPrompt({ ...form, description: transcript }, SESSION_PROMPT_VERSION, session.metadata);
      const context = {
        session_id: session.id,
        prompt_version: prompt.version,
        prompt_hash: prompt.hash,
        history_turns: session.history.turns.length,
        metadata_empty: isEmpty(session.metadata),
      };
      const chat = session.history.toChatPrompt(prompt.system, prompt.user);
      const result = enforceScope(await finalValue(structuredCall(chat, EstimationResult, settings.structuredMaxAttempts, context)));
      session.history.append({ user: prompt.user, assistant: JSON.stringify(result) });
      session.metadata = await updateMetadata(session, transcript, result);
      return { result, promptVersion: prompt.version, cached: null };
    },

    async generateEstimation(request, version) {
      for await (const item of streamEstimation(request, version)) if (item.kind === "done") return item.estimation;
      throw new Error("El stream de la estimación terminó sin resultado");
    },
  };
}
