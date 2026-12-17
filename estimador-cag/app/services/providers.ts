/**
 * Wrapper de proveedores: misma interfaz para OpenAI y Anthropic, y fallback entre ellos.
 *
 * Cada proveedor expone `stream`: fragmentos de texto y, al final, el Completion con el uso.
 * Los reintentos son los del SDK (maxRetries, timeout); withFallback pasa al respaldo si el
 * principal no llega a emitir nada. El resto de la app solo ve Completion.
 */

import Anthropic from "@anthropic-ai/sdk";
import OpenAI from "openai";
import { z } from "zod";

import type { ProviderName, ProviderSettings, Settings } from "../config.ts";
import { errorMessage, log } from "../log.ts";

const OPENAI_TEMPERATURE = 0.2; // estimar es casi determinista
const OPENAI_MAX_TOKENS = 1500; // techo de seguridad, no control de longitud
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
};

export type StreamItem = { readonly kind: "text"; readonly text: string } | { readonly kind: "done"; readonly completion: Completion };

export type Prompt = { readonly systemPrompt: string; readonly userPrompt: string };

export type Provider = {
  readonly label: string; // "openai:gpt-4o-mini", para los logs
  stream(prompt: Prompt): AsyncGenerator<StreamItem>;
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

    async *stream({ systemPrompt, userPrompt }) {
      const stream = await client.chat.completions.create({
        model,
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: userPrompt },
        ],
        temperature: OPENAI_TEMPERATURE,
        max_tokens: OPENAI_MAX_TOKENS,
        stream: true,
        stream_options: { include_usage: true },
      });
      const parts: string[] = [];
      let served = model;
      let usage: OpenAI.CompletionUsage | undefined;
      for await (const chunk of stream) {
        served = chunk.model || served;
        usage = chunk.usage ?? usage; // llega en el último chunk, sin choices
        const text = chunk.choices[0]?.delta.content;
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
          provider: "openai",
          model: served,
          inputTokens: usage.prompt_tokens,
          outputTokens: usage.completion_tokens,
          costUsd: openRouterCost(usage),
          cached: false,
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

    async *stream({ systemPrompt, userPrompt }) {
      let costUsd: number | null = null;
      const stream = client.messages.stream({
        model,
        max_tokens: ANTHROPIC_MAX_TOKENS,
        system: systemPrompt,
        messages: [{ role: "user", content: userPrompt }],
      });
      for await (const event of stream) {
        if (event.type === "content_block_delta" && event.delta.type === "text_delta") {
          yield { kind: "text", text: event.delta.text };
        } else if (event.type === "message_delta") {
          // OpenRouter manda el coste aquí y finalMessage() lo descarta al acumular
          costUsd = openRouterCost(event.usage);
        }
      }
      yield { kind: "done", completion: fromMessage(await stream.finalMessage(), costUsd) };
    },
  };
}

function fromMessage(message: Anthropic.Message, costUsd: number | null): Completion {
  if (message.stop_reason === "refusal") {
    throw new Error(`El modelo rechazó la petición: ${JSON.stringify(message.stop_details)}`);
  }
  return {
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

    async *stream(prompt) {
      const failures: { label: string; error: unknown }[] = [];
      for (const provider of providers) {
        const stream = provider.stream(prompt);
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

/** El proveedor principal con su respaldo (si hay), cada uno con los reintentos y el timeout de Settings. */
export function createProvider(settings: Settings): Provider {
  const options = { maxRetries: settings.llmRetries, timeout: settings.llmTimeoutMs };
  const create = (provider: ProviderSettings) => PROVIDERS[provider.provider](provider, options);
  return withFallback(create(settings.primary), settings.fallback && create(settings.fallback));
}
