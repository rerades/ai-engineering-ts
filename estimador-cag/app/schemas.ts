/**
 * Contrato entre el cliente y el servicio IA. El cliente (static/client.ts) importa solo los tipos.
 */

import { z } from "@hono/zod-openapi";

export const ProjectType = z.enum(["mobile_app", "web_saas", "internal_tool", "data_pipeline"]).openapi("ProjectType");
export const DetailLevel = z.enum(["summary", "medium", "detailed"]).openapi("DetailLevel");
export const OutputFormat = z.enum(["phases_table", "line_items", "narrative"]).openapi("OutputFormat");

export const ReferenceProject = z
  .object({
    name: z.string().min(1).max(100),
    summary: z.string().max(500).openapi({ description: "Qué se hizo, en una o dos frases" }),
    hours: z.number().int().positive().openapi({ description: "Horas reales que costó" }),
  })
  .openapi("ReferenceProject");

export const EstimationRequest = z
  .object({
    description: z.string().min(20).max(2000).openapi({ description: "Descripción del proyecto" }),
    project_type: ProjectType,
    detail_level: DetailLevel,
    output_format: OutputFormat,
    // ponytail: máximo 5 para acotar el tamaño (y el coste) del prompt; subirlo si hace falta más contexto.
    reference_projects: z
      .array(ReferenceProject)
      .max(5)
      .nullish()
      .openapi({ description: "Proyectos parecidos ya hechos, para calibrar las horas" }),
  })
  .openapi("EstimationRequest");

export const EstimationResponse = z
  .object({
    text: z.string(),
    prompt_version: z.string().openapi({ description: "Versión del prompt que generó el texto" }),
  })
  .openapi("EstimationResponse");

export const PromptPreview = z
  .object({ prompt_version: z.string(), system: z.string(), user: z.string() })
  .openapi("PromptPreview");

export type PromptPreview = z.infer<typeof PromptPreview>;
export type ReferenceProject = z.infer<typeof ReferenceProject>;
export type ProjectType = z.infer<typeof ProjectType>;
export type DetailLevel = z.infer<typeof DetailLevel>;
export type OutputFormat = z.infer<typeof OutputFormat>;
export type EstimationRequest = z.infer<typeof EstimationRequest>;
export type EstimationResponse = z.infer<typeof EstimationResponse>;
