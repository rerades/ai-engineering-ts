/**
 * Wrapper de proveedores: misma interfaz para OpenAI y Anthropic.
 *
 * Cada proveedor expone `complete` (llamada normal) y `stream` (fragmentos de texto y, al
 * final, el Completion con el uso). El resto de la app solo ve Completion.
 */

import Anthropic from "@anthropic-ai/sdk";
import OpenAI from "openai";
import { z } from "zod";

import type { ProviderName, Settings } from "../config.ts";

const OPENAI_TEMPERATURE = 0.2; // estimar es casi determinista
const OPENAI_MAX_TOKENS = 1500; // techo de seguridad, no control de longitud
// Claude piensa siempre (thinking adaptativo) y ese pensamiento cuenta contra max_tokens,
// así que el techo es más alto. Sin temperature: los Claude actuales la rechazan.
const ANTHROPIC_MAX_TOKENS = 16000;

export type Completion = {
  readonly text: string;
  readonly model: string; // el modelo que realmente sirvió la respuesta
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly costUsd: number | null; // solo lo informa OpenRouter (usage.cost)
  readonly cached: boolean;
};

export type StreamItem = { readonly kind: "text"; readonly text: string } | { readonly kind: "done"; readonly completion: Completion };

export type Prompt = { readonly systemPrompt: string; readonly transcript: string };

export type Provider = {
  complete(prompt: Prompt): Promise<Completion>;
  stream(prompt: Prompt): AsyncGenerator<StreamItem>;
};

// OpenRouter añade usage.cost, que no está en los tipos de ningún SDK.
const OpenRouterUsage = z.object({ cost: z.number() });

function openRouterCost(usage: unknown): number | null {
  const parsed = OpenRouterUsage.safeParse(usage);
  return parsed.success ? parsed.data.cost : null;
}

function createOpenAIProvider(settings: Settings): Provider {
  const client = new OpenAI({ apiKey: settings.apiKey, baseURL: settings.baseUrl });
  const params = ({ systemPrompt, transcript }: Prompt) => ({
    model: settings.llmModel,
    messages: [
      { role: "system" as const, content: systemPrompt },
      { role: "user" as const, content: transcript },
    ],
    temperature: OPENAI_TEMPERATURE,
    max_tokens: OPENAI_MAX_TOKENS,
  });

  return {
    async complete(prompt) {
      const response = await client.chat.completions.create(params(prompt));
      if (!response.usage) throw new Error("El proveedor no devolvió el uso de tokens");
      return {
        text: response.choices[0]?.message.content ?? "",
        model: response.model,
        inputTokens: response.usage.prompt_tokens,
        outputTokens: response.usage.completion_tokens,
        costUsd: openRouterCost(response.usage),
        cached: false,
      };
    },

    async *stream(prompt) {
      const stream = await client.chat.completions.create({
        ...params(prompt),
        stream: true,
        stream_options: { include_usage: true },
      });
      const parts: string[] = [];
      let model = settings.llmModel;
      let usage: OpenAI.CompletionUsage | undefined;
      for await (const chunk of stream) {
        model = chunk.model || model;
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
          model,
          inputTokens: usage.prompt_tokens,
          outputTokens: usage.completion_tokens,
          costUsd: openRouterCost(usage),
          cached: false,
        },
      };
    },
  };
}

function createAnthropicProvider(settings: Settings): Provider {
  // baseUrl undefined = API de Anthropic; https://openrouter.ai/api = OpenRouter
  const client = new Anthropic({ apiKey: settings.apiKey, baseURL: settings.baseUrl });
  const params = ({ systemPrompt, transcript }: Prompt) => ({
    model: settings.llmModel,
    max_tokens: ANTHROPIC_MAX_TOKENS,
    system: systemPrompt,
    messages: [{ role: "user" as const, content: transcript }],
  });

  return {
    async complete(prompt) {
      const message = await client.messages.create(params(prompt));
      return fromMessage(message, openRouterCost(message.usage));
    },

    async *stream(prompt) {
      let costUsd: number | null = null;
      const stream = client.messages.stream(params(prompt));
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
    model: message.model,
    inputTokens: message.usage.input_tokens,
    outputTokens: message.usage.output_tokens,
    costUsd,
    cached: false,
  };
}

const PROVIDERS: Record<ProviderName, (settings: Settings) => Provider> = {
  openai: createOpenAIProvider,
  anthropic: createAnthropicProvider,
};

export function createProvider(settings: Settings): Provider {
  return PROVIDERS[settings.llmProvider](settings);
}
