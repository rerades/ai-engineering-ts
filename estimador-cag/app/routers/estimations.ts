import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";
import type { Context } from "hono";
import { HTTPException } from "hono/http-exception";
import { streamSSE } from "hono/streaming";
import type { ZodError } from "zod";

import type { ProviderName } from "../config.ts";
import { ESTIMATION_EXAMPLES } from "../context/examples.ts";
import { buildSystemPrompt, errorMessage, type Estimator, SYSTEM_INSTRUCTIONS } from "../services/llm-service.ts";
import type { Completion } from "../services/providers.ts";

const MIN_TRANSCRIPTION_LENGTH = 1;

const EstimationRequest = z.object({
  transcription: z.string().min(MIN_TRANSCRIPTION_LENGTH).openapi({ description: "Transcripción de la reunión con el cliente" }),
});

const EstimationResponse = z
  .object({
    estimation: z.string(),
    model: z.string(),
    provider: z.string(),
    input_tokens: z.number().int(),
    output_tokens: z.number().int(),
    cost_usd: z.number().nullable().openapi({ description: "Coste real cobrado por OpenRouter (usage.cost)" }),
    cached: z.boolean().openapi({ description: "True si la respuesta salió de la caché exact-match, sin llamar al LLM" }),
    created_at: z.iso.datetime(),
  })
  .openapi("EstimationResponse");

const ErrorDetail = z.object({ detail: z.string() }).openapi("ErrorDetail");

const ValidationError = z
  .object({ detail: z.array(z.object({ type: z.string(), loc: z.array(z.union([z.string(), z.number()])), msg: z.string() })) })
  .openapi("ValidationError");

const CAGContext = z
  .object({
    system_instructions: z.string(),
    examples: z.array(z.object({ meeting_summary: z.string(), estimation: z.string() })),
    system_prompt: z.string(),
  })
  .openapi("CAGContext");

const json = <T extends z.ZodType>(schema: T, description: string) => ({ content: { "application/json": { schema } }, description });
const estimationBody = { body: { content: { "application/json": { schema: EstimationRequest } }, required: true } };
const llmErrors = {
  422: json(ValidationError, "La petición no cumple el esquema"),
  502: json(ErrorDetail, "Error llamando al LLM"),
};

const estimateRoute = createRoute({
  method: "post",
  path: "/estimate",
  tags: ["estimations"],
  request: estimationBody,
  responses: { 200: json(EstimationResponse, "Estimación generada"), ...llmErrors },
});

const estimateStreamRoute = createRoute({
  method: "post",
  path: "/estimate/stream",
  tags: ["estimations"],
  description:
    "Server-Sent Events: un evento `text` por fragmento (string JSON) y un evento final `done` con el mismo cuerpo que /estimate. " +
    "Si el LLM falla a mitad, el último evento es `error` con `{detail}`.",
  request: estimationBody,
  responses: {
    200: { content: { "text/event-stream": { schema: z.string() } }, description: "Stream SSE de la estimación" },
    422: llmErrors[422],
  },
});

const contextRoute = createRoute({
  method: "get",
  path: "/context",
  tags: ["estimations"],
  description: "Lo que recibe el modelo en cada llamada, además de la transcripción.",
  responses: { 200: json(CAGContext, "Contexto CAG") },
});

function fastApiValidationHook(result: { success: true } | { success: false; error: ZodError; target: string }, c: Context) {
  if (result.success) return;
  const loc = result.target === "json" ? "body" : result.target;
  const detail = result.error.issues.map((issue) => ({
    type: issue.code,
    loc: [loc, ...issue.path.map((key) => (typeof key === "number" ? key : String(key)))],
    msg: issue.message,
  }));
  return c.json({ detail }, 422);
}

export function estimationsRouter({ estimator, provider }: { estimator: Estimator; provider: ProviderName }) {
  const llmError = (error: unknown) => ({ detail: `Error llamando al LLM: ${errorMessage(error)}` });

  const toResponse = (completion: Completion): z.infer<typeof EstimationResponse> => ({
    estimation: completion.text,
    model: completion.model,
    provider,
    input_tokens: completion.inputTokens,
    output_tokens: completion.outputTokens,
    cost_usd: completion.costUsd,
    cached: completion.cached,
    created_at: new Date().toISOString(),
  });

  const router = new OpenAPIHono({ defaultHook: fastApiValidationHook });
  // El validador de Hono lanza un 400 con el JSON malformado; FastAPI responde 422 json_invalid.
  router.onError((error, c) => {
    if (error instanceof HTTPException && error.status === 400) {
      return c.json({ detail: [{ type: "json_invalid", loc: ["body"], msg: error.message }] }, 422);
    }
    throw error;
  });

  return router
    .openapi(estimateRoute, async (c) => {
      try {
        const completion = await estimator.generateEstimation(c.req.valid("json").transcription);
        return c.json(toResponse(completion), 200);
      } catch (error) {
        return c.json(llmError(error), 502);
      }
    })
    .openapi(estimateStreamRoute, (c) => {
      const { transcription } = c.req.valid("json");
      return streamSSE(c, async (stream) => {
        try {
          for await (const item of estimator.streamEstimation(transcription)) {
            if (stream.aborted) break; // cierra el generador y, con él, la llamada al proveedor
            if (item.kind === "text") await stream.writeSSE({ event: "text", data: JSON.stringify(item.text) });
            else await stream.writeSSE({ event: "done", data: JSON.stringify(toResponse(item.completion)) });
          }
        } catch (error) {
          await stream.writeSSE({ event: "error", data: JSON.stringify(llmError(error)) });
        }
      });
    })
    .openapi(contextRoute, (c) =>
      c.json(
        {
          system_instructions: SYSTEM_INSTRUCTIONS,
          examples: ESTIMATION_EXAMPLES.map(({ meetingSummary, estimation }) => ({ meeting_summary: meetingSummary, estimation })),
          system_prompt: buildSystemPrompt(),
        },
        200,
      ),
    );
}
