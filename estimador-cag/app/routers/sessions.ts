/**
 * Estimación conversacional: una sesión guarda el historial y project_metadata entre turnos. Cada turno es
 * multipart/form-data porque puede llevar adjuntos; su texto se extrae aquí y se añade a la transcripción.
 */

import { createRoute, z } from "@hono/zod-openapi";
import type { Context } from "hono";
import { bodyLimit } from "hono/body-limit";

import { AttachmentExtractionError, extractText, UnsupportedAttachmentError } from "../attachments.ts";
import type { Settings } from "../config.ts";
import { InputGuardrailViolation } from "../guardrails/input.ts";
import { log } from "../log.ts";
import { TurnObserved } from "../observe.ts";
import { AcbResponse, DetailLevel, EstimationResponse, OutputFormat, ProjectType } from "../schemas.ts";
import type { Estimator, SessionTurn } from "../services/llm-service.ts";
import { AnchorRule, ProjectMetadata, type SessionStore, Tier, TierRule } from "../sessions.ts";
import { ErrorDetail, fastApiRouter, guardrailResponse, json, llmError, llmErrors, toResponse, ValidationError } from "./estimations.ts";

const MAX_ATTACHMENTS = 5; // ponytail: acota el prompt junto con MAX_ATTACHMENT_CHARS; subirlo si hace falta

const SessionCreated = z.object({ session_id: z.string() }).openapi("SessionCreated");

export const SessionState = z
  .object({
    session_id: z.string(),
    project_metadata: ProjectMetadata,
    turns: z.number().int().openapi({ description: "Turnos en la ventana del historial: los que verá el modelo en el siguiente" }),
    max_turns: z.number().int().openapi({ description: "SESSION_MAX_TURNS: a partir de ahí los más antiguos salen de la ventana" }),
    summary: z
      .string()
      .nullable()
      .openapi({ description: "Resumen acumulado de los turnos normales que salieron de la ventana; null hasta que sale el primero" }),
    anchors: z.array(z.object({ rules: z.array(AnchorRule), transcript: z.string() })).openapi({
      description:
        "Los turnos anclados que ya salieron de la ventana, en orden, con las reglas que los anclaron y lo que escribió el cliente " +
        "(con sus adjuntos): siguen literales en el prompt",
    }),
    last_resolved_tier: Tier.nullable().openapi({ description: "El tier del último turno; null hasta el primero" }),
    last_tier_rule: TierRule.nullable().openapi({ description: "La regla que decidió ese tier (explicit_override si lo eligió quien llama)" }),
    last_turn_observed: TurnObserved.nullable().openapi({ description: "Lo que costó y tardó el último turno, llamada a llamada; null hasta el primero" }),
  })
  .openapi("SessionState");
export type SessionState = z.infer<typeof SessionState>;

// Con un solo fichero el validador da un File, con varios un array. Un <input type=file> sin nada elegido
// manda una parte vacía sin nombre de fichero (llega como "" o como un File sin nombre): no es un adjunto.
const Attachments = z
  .preprocess(
    (value) => [value ?? []].flat().filter((file) => file !== "" && !(file instanceof File && file.name === "" && file.size === 0)),
    z.array(z.instanceof(File, { message: "Tiene que ser un fichero" })).max(MAX_ATTACHMENTS),
  )
  .openapi({ type: "array", items: { type: "string", format: "binary" }, description: `Hasta ${MAX_ATTACHMENTS} ficheros .pdf o .docx` });

const SessionTurnForm = z
  .object({
    transcript: z.string().min(20).max(20_000).openapi({ description: "Lo que dice el cliente en este turno" }),
    project_type: ProjectType,
    detail_level: DetailLevel,
    output_format: OutputFormat,
    tier: Tier.optional().openapi({ description: "Para quién es la estimación. Sin él, lo deducen las reglas a partir del turno y de project_metadata" }),
    attachments: Attachments,
  })
  .openapi("SessionTurnForm");

const SessionParams = z.object({ session_id: z.string().openapi({ param: { name: "session_id", in: "path" } }) });
const notFound = json(ErrorDetail, "La sesión no existe (o se perdió al reiniciar el servidor)");

const createSessionRoute = createRoute({
  method: "post",
  path: "/sessions",
  tags: ["sessions"],
  responses: { 201: json(SessionCreated, "Sesión nueva, sin historial ni metadatos") },
});

const getSessionRoute = createRoute({
  method: "get",
  path: "/sessions/{session_id}",
  tags: ["sessions"],
  description:
    "project_metadata (lo que se sabe del proyecto), cuántos turnos hay en la ventana del historial, el resumen de los que salieron, " +
    "los turnos anclados y el tier del último turno con la regla que lo decidió.",
  request: { params: SessionParams },
  responses: { 200: json(SessionState, "Estado de la sesión"), 404: notFound },
});

export function sessionsRouter({
  estimator,
  store,
  settings,
}: {
  estimator: Estimator;
  store: SessionStore;
  settings: Pick<Settings, "maxAttachmentChars" | "maxUploadBytes">;
}) {
  // Los dos endpoints de un turno reciben el mismo formulario y solo cambian en cómo estiman y en lo que responden.
  const turnRoute = <P extends string, T extends z.ZodType>(path: P, response: T, summary: string, description: string) =>
    createRoute({
      method: "post",
      path,
      tags: ["sessions"],
      description,
      // ponytail: respuesta JSON de una vez; pasar a SSE como /estimate/stream cuando el cliente quiera ver los parciales.
      middleware: [
        bodyLimit({
          maxSize: settings.maxUploadBytes,
          onError: (c) => c.json({ detail: `La petición pasa de ${Math.round(settings.maxUploadBytes / 1024 / 1024)} MB (MAX_UPLOAD_MB)` }, 413),
        }),
      ] as const,
      request: {
        params: SessionParams,
        body: { content: { "multipart/form-data": { schema: SessionTurnForm } }, required: true },
      },
      responses: {
        200: json(response, summary),
        400: llmErrors[400],
        404: notFound,
        413: json(ErrorDetail, "La petición pasa de MAX_UPLOAD_MB"),
        415: json(ErrorDetail, "Un adjunto no es .pdf ni .docx"),
        422: json(ValidationError, "La petición no cumple el esquema, o un adjunto no se puede leer"),
        502: llmErrors[502],
        503: llmErrors[503],
      },
    });

  const estimateRoute = turnRoute(
    "/sessions/{session_id}/estimate",
    EstimationResponse,
    "Estimación del turno",
    "Un turno de la conversación. El texto de los adjuntos se añade a la transcripción tras una línea " +
      "`--- attachment: <nombre> ---`. El modelo recibe project_metadata, el resumen y el tier en el system, los turnos " +
      "anclados y los últimos SESSION_MAX_TURNS turnos; después, otro LLM actualiza project_metadata y, si un turno " +
      "normal salió de la ventana, otro lo integra en el resumen. Solo el primer turno, que aún no " +
      "depende de la conversación, puede salir de la caché exacta o de la semántica (`cached`).",
  );

  const estimateAcbRoute = turnRoute(
    "/sessions/{session_id}/estimate-acb",
    AcbResponse,
    "Estimación del turno revisada por el Critic, con el rastro de cada ronda en `acb`",
    "El mismo turno que /estimate, con Actor-Critic-Boss: el actor estima, un Critic (CRITIC_MODEL) lo audita y el Boss " +
      "acepta, le devuelve al actor lo que marcó (hasta BOSS_MAX_ITERATIONS rondas) o se queda con el último borrador " +
      "con las salvedades delante del summary. No usa las cachés. `acb` lleva el veredicto, la confianza y los issues de cada ronda.",
  );

  /** La sesión y el turno, con el texto de los adjuntos; o la respuesta de error (404, 415 o 422). */
  async function readTurn(c: Context, sessionId: string, { transcript, attachments, ...form }: z.infer<typeof SessionTurnForm>) {
    const session = store.get(sessionId);
    if (!session) return c.json({ detail: "La sesión no existe" }, 404);
    const extracted: { filename: string; text: string }[] = [];
    for (const [index, file] of attachments.entries()) {
      try {
        extracted.push({ filename: file.name, text: await extractText(file.name, new Uint8Array(await file.arrayBuffer()), settings.maxAttachmentChars) });
      } catch (error) {
        if (error instanceof UnsupportedAttachmentError) return c.json({ detail: error.message }, 415);
        if (error instanceof AttachmentExtractionError) {
          return c.json({ detail: [{ type: "attachment_unreadable", loc: ["body", "attachments", index], msg: error.message }] }, 422);
        }
        throw error;
      }
    }
    log("info", "session_turn", { session_id: session.id, transcript_chars: transcript.length, attachments: extracted.map(({ filename }) => filename) });
    const turn: SessionTurn = { ...form, transcript, attachments: extracted };
    return { session, turn };
  }

  /** 400 si salta un guardarraíl; un fallo del LLM, como en /estimate. */
  function turnError(c: Context, error: unknown) {
    if (error instanceof InputGuardrailViolation) return guardrailResponse(c, error);
    const { status, detail } = llmError(error);
    return c.json({ detail }, status);
  }

  return fastApiRouter()
    .openapi(createSessionRoute, (c) => {
      const session = store.create();
      log("info", "session_created", { session_id: session.id });
      return c.json({ session_id: session.id }, 201);
    })
    .openapi(getSessionRoute, (c) => {
      const session = store.get(c.req.valid("param").session_id);
      if (!session) return c.json({ detail: "La sesión no existe" }, 404);
      const { id, metadata, history, tier, lastObserved } = session;
      return c.json(
        {
          session_id: id,
          project_metadata: metadata,
          turns: history.turns.length,
          max_turns: history.maxTurns,
          summary: history.summary,
          anchors: history.anchors.map(({ anchor, transcript }) => ({ rules: [...anchor], transcript })),
          last_resolved_tier: tier?.tier ?? null,
          last_tier_rule: tier?.rule ?? null,
          last_turn_observed: lastObserved,
        },
        200,
      );
    })
    .openapi(estimateRoute, async (c) => {
      const read = await readTurn(c, c.req.valid("param").session_id, c.req.valid("form"));
      if (!("turn" in read)) return read;
      try {
        return c.json(toResponse(await estimator.estimateTurn(read.session, read.turn)), 200);
      } catch (error) {
        return turnError(c, error);
      }
    })
    .openapi(estimateAcbRoute, async (c) => {
      const read = await readTurn(c, c.req.valid("param").session_id, c.req.valid("form"));
      if (!("turn" in read)) return read;
      try {
        const estimation = await estimator.estimateTurnWithAcb(read.session, read.turn);
        return c.json({ ...toResponse(estimation), acb: estimation.acb }, 200);
      } catch (error) {
        return turnError(c, error);
      }
    });
}
