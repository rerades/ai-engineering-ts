/**
 * Wrapper de proveedores: misma interfaz para OpenAI y Anthropic, y fallback entre ellos.
 *
 * Cada proveedor expone `stream`: fragmentos de texto y, al final, el Completion con el uso.
 * Los reintentos son los del SDK (maxRetries, timeout); withFallback pasa al respaldo si el
 * principal no llega a emitir nada. El resto de la app solo ve Completion.
 */

import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import OpenAI from "openai";
import { zodResponseFormat } from "openai/helpers/zod";
import { z } from "zod";

import type { ProviderName, ProviderSettings, Settings } from "../config.ts";
import { errorMessage, log } from "../log.ts";
import { startWire, type Wire } from "../observe.ts";

const OPENAI_TEMPERATURE = 0.2; // estimar es casi determinista
const OPENAI_MAX_TOKENS = 4000; // techo de seguridad, no control de longitud (15 fases en JSON caben)
// Claude piensa siempre (thinking adaptativo) y ese pensamiento cuenta contra max_tokens,
// así que el techo es más alto. Sin temperature: los Claude actuales la rechazan.
const ANTHROPIC_MAX_TOKENS = 16000;

export type Completion = {
  readonly text: string;
  readonly provider: ProviderName; // el que respondió: con fallback puede no ser LLM_PROVIDER
  readonly model: string; // el modelo que realmente sirvió la respuesta
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly costUsd: number | null; // solo lo informa OpenRouter (usage.cost)
  readonly cached: boolean;
  /** El modelo se negó a responder: un intento fallido más, no una caída del proveedor. */
  readonly refusal?: string;
  /** La petición HTTP que lo trajo: estado, cabeceras de rate limit, usage sin tocar. Los proveedores falsos no lo traen. */
  readonly wire?: Wire;
};

export type StreamItem = { readonly kind: "text"; readonly text: string } | { readonly kind: "done"; readonly completion: Completion };

export type ChatMessage = { readonly role: "user" | "assistant"; readonly content: string };
/** El system aparte y la conversación: un intento fallido añade la respuesta mala y el error. */
export type ChatPrompt = { readonly system: string; readonly messages: readonly ChatMessage[] };

export type Provider = {
  readonly label: string; // "openai:gpt-4o-mini", para los logs
  /** `format` es el esquema zod que el proveedor impone con su salida estructurada nativa. */
  stream(prompt: ChatPrompt, format: z.ZodType): AsyncGenerator<StreamItem>;
};

type ClientOptions = { readonly maxRetries: number; readonly timeout: number };

// OpenRouter añade usage.cost, que no está en los tipos de ningún SDK.
const OpenRouterUsage = z.object({ cost: z.number() });

function openRouterCost(usage: unknown): number | null {
  const parsed = OpenRouterUsage.safeParse(usage);
  return parsed.success ? parsed.data.cost : null;
}

function createOpenAIProvider({ model, apiKey, baseUrl }: ProviderSettings, options: ClientOptions): Provider {
  const client = new OpenAI({ apiKey, baseURL: baseUrl, ...options });
  return {
    label: `openai:${model}`,

    async *stream({ system, messages }, format) {
      const sent = [{ role: "system" as const, content: system }, ...messages];
      const wire = startWire(sent);
      const { data: stream, response } = await client.chat.completions
        .create({
          model,
          messages: sent,
          response_format: zodResponseFormat(format, "estimation"),
          temperature: OPENAI_TEMPERATURE,
          max_tokens: OPENAI_MAX_TOKENS,
          stream: true,
          stream_options: { include_usage: true },
        })
        .withResponse();
      const parts: string[] = [];
      const refusal: string[] = [];
      let served = model;
      let usage: OpenAI.CompletionUsage | undefined;
      for await (const chunk of stream) {
        served = chunk.model || served;
        usage = chunk.usage ?? usage; // llega en el último chunk, sin choices
        const delta = chunk.choices[0]?.delta;
        if (delta?.refusal) refusal.push(delta.refusal);
        const text = delta?.content;
        if (text) {
          parts.push(text);
          yield { kind: "text", text };
        }
      }
      if (!usage) throw new Error("El proveedor no devolvió el uso (include_usage) en el streaming");
      yield {
        kind: "done",
        completion: {
          text: parts.join(""),
          ...(refusal.length > 0 && { refusal: refusal.join("") }),
          provider: "openai",
          model: served,
          inputTokens: usage.prompt_tokens,
          outputTokens: usage.completion_tokens,
          costUsd: openRouterCost(usage),
          cached: false,
          wire: wire(response, usage, usage.prompt_tokens_details?.cached_tokens),
        },
      };
    },
  };
}

function createAnthropicProvider({ model, apiKey, baseUrl }: ProviderSettings, options: ClientOptions): Provider {
  // baseUrl undefined = API de Anthropic; https://openrouter.ai/api = OpenRouter
  const client = new Anthropic({ apiKey, baseURL: baseUrl, ...options });
  return {
    label: `anthropic:${model}`,

    async *stream({ system, messages }, format) {
      let costUsd: number | null = null;
      const wire = startWire({ system, messages });
      const stream = client.messages.stream({
        model,
        max_tokens: ANTHROPIC_MAX_TOKENS,
        system,
        messages: [...messages],
        output_config: { format: anthropicFormat(format) },
      });
      const { response } = await stream.withResponse(); // antes del primer evento: un fallo HTTP sigue yendo al respaldo
      for await (const event of stream) {
        if (event.type === "content_block_delta" && event.delta.type === "text_delta") {
          yield { kind: "text", text: event.delta.text };
        } else if (event.type === "message_delta") {
          // OpenRouter manda el coste aquí y finalMessage() lo descarta al acumular
          costUsd = openRouterCost(event.usage);
        }
      }
      const message = await stream.finalMessage();
      yield { kind: "done", completion: { ...fromMessage(message, costUsd), wire: wire(response, message.usage, message.usage.cache_read_input_tokens) } };
    },
  };
}

/**
 * El helper pasa a la descripción las restricciones que Anthropic no admite (min, max…). Solo se envía
 * el esquema: con su `parse`, el SDK valida él mismo y lanza, y entonces streamStructured no podría
 * devolverle el error al modelo.
 */
function anthropicFormat(format: z.ZodType) {
  const { type, schema } = zodOutputFormat(format);
  return { type, schema };
}

function fromMessage(message: Anthropic.Message, costUsd: number | null): Completion {
  // No se lanza: antes del primer trozo, withFallback lo tomaría por una caída y pasaría la petición al respaldo.
  const refusal = message.stop_reason === "refusal" ? (message.stop_details?.explanation ?? "sin explicación") : undefined;
  return {
    ...(refusal && { refusal }),
    text: message.content.flatMap((block) => (block.type === "text" ? [block.text] : [])).join(""),
    provider: "anthropic",
    model: message.model,
    inputTokens: message.usage.input_tokens,
    outputTokens: message.usage.output_tokens,
    costUsd,
    cached: false,
  };
}

/** Ningún proveedor llegó a responder: el servicio no está disponible (503), no es un fallo de la respuesta (502). */
export class ProvidersUnavailableError extends Error {
  constructor(failures: { label: string; error: unknown }[]) {
    super(`Ningún proveedor del LLM disponible: ${failures.map(({ label, error }) => `${label}: ${errorMessage(error)}`).join("; ")}`);
    this.name = "ProvidersUnavailableError";
  }
}

/**
 * Prueba los proveedores en orden y se queda con el primero que emite algo. Un fallo antes del primer
 * elemento (HTTP, red, timeout, ya con los reintentos del SDK) pasa al siguiente; si fallan todos,
 * ProvidersUnavailableError.
 */
// ponytail: un corte a mitad de stream se propaga sin cambiar de proveedor; hacerlo exigiría
// descartar lo ya emitido al cliente. Añadirlo si los cortes a mitad resultan frecuentes.
export function withFallback(primary: Provider, fallback?: Provider): Provider {
  const providers = fallback ? [primary, fallback] : [primary];
  return {
    label: providers.map(({ label }) => label).join(" → "),

    async *stream(prompt, format) {
      const failures: { label: string; error: unknown }[] = [];
      for (const provider of providers) {
        const stream = provider.stream(prompt, format);
        let first: IteratorResult<StreamItem>;
        try {
          first = await stream.next();
        } catch (error) {
          failures.push({ label: provider.label, error });
          log("error", "llm_provider_failed", { provider: provider.label, error: errorMessage(error) });
          continue;
        }
        try {
          if (first.done) return;
          yield first.value;
          yield* stream;
        } finally {
          await stream.return(undefined); // si el cliente corta a medias, se cierra también la petición HTTP
        }
        return;
      }
      throw new ProvidersUnavailableError(failures);
    },
  };
}

const PROVIDERS: Record<ProviderName, (settings: ProviderSettings, options: ClientOptions) => Provider> = {
  openai: createOpenAIProvider,
  anthropic: createAnthropicProvider,
};

/**
 * El proveedor principal con su respaldo (si hay), cada uno con los reintentos y el timeout de Settings. `model`
 * cambia el modelo del principal (el Critic usa CRITIC_MODEL); el respaldo sigue igual.
 */
export function createProvider(settings: Settings, model = settings.primary.model): Provider {
  const options = { maxRetries: settings.llmRetries, timeout: settings.llmTimeoutMs };
  const create = (provider: ProviderSettings) => PROVIDERS[provider.provider](provider, options);
  return withFallback(create({ ...settings.primary, model }), settings.fallback && create(settings.fallback));
}
