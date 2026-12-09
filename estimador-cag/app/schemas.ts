/**
 * Contrato entre el cliente y el servicio IA. El cliente (static/client.ts) importa solo los tipos.
 */

import { z } from "@hono/zod-openapi";

export const ProjectType = z.enum(["mobile_app", "web_saas", "internal_tool", "data_pipeline"]).openapi("ProjectType");
export const DetailLevel = z.enum(["summary", "medium", "detailed"]).openapi("DetailLevel");
export const OutputFormat = z.enum(["phases_table", "line_items", "narrative"]).openapi("OutputFormat");

export const EstimationRequest = z
  .object({
    description: z.string().min(20).max(2000).openapi({ description: "Descripción del proyecto" }),
    project_type: ProjectType,
    detail_level: DetailLevel,
    output_format: OutputFormat,
  })
  .openapi("EstimationRequest");

export const EstimationResponse = z
  .object({
    text: z.string(),
    prompt_version: z.string().openapi({ description: "Versión del prompt que generó el texto" }),
  })
  .openapi("EstimationResponse");

export const CAGContext = z
  .object({
    system_instructions: z.string(),
    examples: z.array(z.object({ meeting_summary: z.string(), estimation: z.string() })),
    system_prompt: z.string(),
  })
  .openapi("CAGContext");

export type CAGContext = z.infer<typeof CAGContext>;
export type ProjectType = z.infer<typeof ProjectType>;
export type DetailLevel = z.infer<typeof DetailLevel>;
export type OutputFormat = z.infer<typeof OutputFormat>;
export type EstimationRequest = z.infer<typeof EstimationRequest>;
export type EstimationResponse = z.infer<typeof EstimationResponse>;
