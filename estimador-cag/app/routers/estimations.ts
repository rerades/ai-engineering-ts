import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";
import type { Context } from "hono";
import { HTTPException } from "hono/http-exception";
import { streamSSE } from "hono/streaming";
import type { ZodError } from "zod";

import { PROMPT_VERSIONS } from "../prompts/loader.ts";
import { EstimationRequest, EstimationResponse, PromptPreview } from "../schemas.ts";
import { errorMessage } from "../log.ts";
import type { Estimation, Estimator } from "../services/llm-service.ts";
import { ProvidersUnavailableError } from "../services/providers.ts";
import { InputGuardrailViolation } from "../guardrails/input.ts";

export const ErrorDetail = z.object({ detail: z.string() }).openapi("ErrorDetail");

const GuardrailError = z
  .object({ detail: z.object({ reason: z.enum(["pii", "prompt_injection", "moderation"]), message: z.string() }) })
  .openapi("GuardrailError");

export const ValidationError = z
  .object({ detail: z.array(z.object({ type: z.string(), loc: z.array(z.union([z.string(), z.number()])), msg: z.string() })) })
  .openapi("ValidationError");

export const json = <T extends z.ZodType>(schema: T, description: string) => ({ content: { "application/json": { schema } }, description });
const PromptVersionQuery = z.object({
  prompt_version: z
    .enum(PROMPT_VERSIONS as [string, ...string[]])
    .optional()
    .openapi({ description: "Versión del prompt (carpeta de app/prompts/estimation/). Sin ella, PROMPT_VERSION" }),
});

const estimationInput = {
  query: PromptVersionQuery,
  body: { content: { "application/json": { schema: EstimationRequest } }, required: true },
};
export const llmErrors = {
  400: json(GuardrailError, "Un guardarraíl de entrada rechazó la petición: datos personales, instrucciones para el modelo o moderación"),
  422: json(ValidationError, "La petición no cumple el esquema"),
  502: json(ErrorDetail, "El LLM falló a mitad de la respuesta, o ninguna respuesta cumplió el esquema en STRUCTURED_MAX_ATTEMPTS intentos"),
  503: json(ErrorDetail, "Ningún proveedor del LLM (ni el principal ni el respaldo) llegó a responder"),
};

const estimateRoute = createRoute({
  method: "post",
  path: "/estimate",
  tags: ["estimations"],
  request: estimationInput,
  responses: { 200: json(EstimationResponse, "Estimación generada"), ...llmErrors },
});

const estimateStreamRoute = createRoute({
  method: "post",
  path: "/estimate/stream",
  tags: ["estimations"],
  description:
    "Server-Sent Events: `partial` con el objeto a medias del intento en curso (sin validar), `retry` con " +
    "`{attempt, max_attempts, errors}` cuando una respuesta no cumple el esquema (lo parcial anterior ya no vale) " +
    "y un evento final `done` con el mismo cuerpo que /estimate; en un hit de caché, `done` es el único evento. " +
    "Si el LLM falla, el último evento es `error` con `{status, detail}`: status es el código que habría dado /estimate (502 o 503).",
  request: estimationInput,
  responses: {
    200: { content: { "text/event-stream": { schema: z.string() } }, description: "Stream SSE de la estimación" },
    400: llmErrors[400],
    422: llmErrors[422],
  },
});

const promptRoute = createRoute({
  method: "post",
  path: "/prompt",
  tags: ["estimations"],
  description: "El prompt (system y user) que recibiría el modelo para esta petición, sin llamarlo.",
  request: estimationInput,
  responses: { 200: json(PromptPreview, "Prompt renderizado"), 422: llmErrors[422] },
});

export function fastApiValidationHook(result: { success: true } | { success: false; error: ZodError; target: string }, c: Context) {
  if (result.success) return;
  const loc = result.target === "json" || result.target === "form" ? "body" : result.target;
  const detail = result.error.issues.map((issue) => ({
    type: issue.code,
    loc: [loc, ...issue.path.map((key) => (typeof key === "number" ? key : String(key)))],
    msg: issue.message,
  }));
  return c.json({ detail }, 422);
}

// 503: ningún proveedor llegó a responder (el servicio no está). 502: respondió, pero falló a mitad o no validó.
export const llmError = (error: unknown) =>
  error instanceof ProvidersUnavailableError
    ? ({ status: 503, detail: error.message } as const)
    : ({ status: 502, detail: `Error llamando al LLM: ${errorMessage(error)}` } as const);

export const toResponse = ({ result, promptVersion, cached }: Estimation): EstimationResponse => ({ result, prompt_version: promptVersion, cached });

export const guardrailResponse = (c: Context, error: InputGuardrailViolation) =>
  c.json({ detail: { reason: error.reason, message: error.message } }, 400);

/** Un router con los 422 de FastAPI: los del esquema y el del cuerpo que ni se puede leer. */
export function fastApiRouter() {
  const router = new OpenAPIHono({ defaultHook: fastApiValidationHook });
  // El validador de Hono lanza un 400 con el JSON (o el multipart) malformado; FastAPI responde 422 json_invalid.
  router.onError((error, c) => {
    if (error instanceof HTTPException && error.status === 400) {
      return c.json({ detail: [{ type: "json_invalid", loc: ["body"], msg: error.message }] }, 422);
    }
    throw error;
  });
  return router;
}

export function estimationsRouter({ estimator }: { estimator: Estimator }) {
  return fastApiRouter()
    .openapi(estimateRoute, async (c) => {
      const request = c.req.valid("json");
      try {
        await estimator.checkInput(request);
        return c.json(toResponse(await estimator.generateEstimation(request, c.req.valid("query").prompt_version)), 200);
      } catch (error) {
        if (error instanceof InputGuardrailViolation) return guardrailResponse(c, error);
        const { status, detail } = llmError(error);
        return c.json({ detail }, status);
      }
    })
    .openapi(estimateStreamRoute, async (c) => {
      const request = c.req.valid("json");
      const version = c.req.valid("query").prompt_version;
      try {
        await estimator.checkInput(request); // antes de abrir el SSE: después ya se ha respondido 200
      } catch (error) {
        if (error instanceof InputGuardrailViolation) return guardrailResponse(c, error);
        throw error;
      }
      return streamSSE(c, async (stream) => {
        try {
          for await (const item of estimator.streamEstimation(request, version)) {
            if (stream.aborted) break; // cierra el generador y, con él, la llamada al proveedor
            if (item.kind === "partial") await stream.writeSSE({ event: "partial", data: JSON.stringify(item.value) });
            else if (item.kind === "retry") {
              const { attempt, maxAttempts, errors } = item;
              await stream.writeSSE({ event: "retry", data: JSON.stringify({ attempt, max_attempts: maxAttempts, errors }) });
            } else await stream.writeSSE({ event: "done", data: JSON.stringify(toResponse(item.estimation)) });
          }
        } catch (error) {
          await stream.writeSSE({ event: "error", data: JSON.stringify(llmError(error)) });
        }
      });
    })
    .openapi(promptRoute, (c) => {
      const { version, system, user } = estimator.renderPrompt(c.req.valid("json"), c.req.valid("query").prompt_version);
      return c.json({ prompt_version: version, system, user }, 200);
    });
}
