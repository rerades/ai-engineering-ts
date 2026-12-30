/**
 * Único sitio que sabe dónde viven las plantillas y cómo se renderizan.
 *
 * Cada versión es una carpeta inmutable (estimation/v1/, estimation/v2/…): para cambiar un prompt
 * publicado se copia la carpeta a la versión siguiente. tests/prompts/templates.test.ts congela las publicadas.
 */

import { createHash } from "node:crypto";
import { readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

import nunjucks from "nunjucks";

import { log } from "../log.ts";
import type { CriticFeedback, DetailLevel, EstimationRequest, EstimationResult } from "../schemas.ts";
import { EMPTY_METADATA, type ProjectMetadata, type Tier, type Turn } from "../sessions.ts";

export const DEFAULT_PROMPT_VERSION = "v3";
/**
 * Las sesiones necesitan <project_metadata> (desde v4), <resumen_conversacion> (desde v5), <audience> (desde v6) y
 * <critic_feedback> (desde v7), y v8 calibra con ejemplos de 190 a 1.912 h y saca la duración de las fases: no siguen a
 * PROMPT_VERSION.
 */
export const SESSION_PROMPT_VERSION = "v8";

const PROMPTS_DIR = new URL(".", import.meta.url);

/** Las versiones que existen: las carpetas de estimation/, leídas una vez al arrancar. */
export const PROMPT_VERSIONS: readonly string[] = readdirSync(new URL("estimation/", PROMPTS_DIR)).sort();

/** `hash` identifica el contenido exacto (system + user): dos renders con el mismo hash enviaron lo mismo. */
export type RenderedPrompt = { readonly version: string; readonly system: string; readonly user: string; readonly hash: string };

// Las opciones del Environment de Jinja2 en la versión Python. autoescape va explícito porque Nunjucks
// escapa HTML por defecto y Jinja2 no.
// ponytail: throwOnUndefined (≈ StrictUndefined) solo salta en {{ x }}, no en {% if x %};
// por eso los tests de prompts renderizan cada rama de cada versión.
const env = new nunjucks.Environment(new nunjucks.FileSystemLoader(fileURLToPath(PROMPTS_DIR)), {
  autoescape: false,
  throwOnUndefined: true,
  trimBlocks: true,
  lstripBlocks: true,
});

/** `dir` es la carpeta del prompt con su versión ("estimation/v3"); `version` es lo que se registra. */
function render(dir: string, version: string, context: object): RenderedPrompt {
  const renderOne = (template: string) => env.render(`${dir}/${template}`, context).trim();
  const [system, user] = [renderOne("system.j2"), renderOne("user.j2")];
  const hash = createHash("sha256")
    .update(JSON.stringify([system, user]))
    .digest("hex")
    .slice(0, 16);
  log("info", "prompt_rendered", { prompt_version: version, prompt_hash: hash, system_chars: system.length, user_chars: user.length });
  return { version, system, user, hash };
}

/**
 * `metadata` solo lo usan las versiones con bloque <project_metadata> (v4+), `summary` las que tienen
 * <resumen_conversacion> (v5+), `tier` las que tienen <audience> (v6+) y `criticFeedback` las que tienen
 * <critic_feedback> (v7+); fuera de una sesión van vacíos (default), y el feedback solo llega en Actor-Critic-Boss.
 */
export function renderEstimationPrompt(
  request: EstimationRequest,
  version = DEFAULT_PROMPT_VERSION,
  metadata: ProjectMetadata = EMPTY_METADATA,
  summary: string | null = null,
  tier: Tier = "default",
  criticFeedback: CriticFeedback | null = null,
): RenderedPrompt {
  return render(`estimation/${version}`, version, { ...request, metadata, summary, tier, critic_feedback: criticFeedback });
}

/** La versión del Critic. v2 ya no revisa las sumas, que impone EstimationResult. */
export const CRITIC_PROMPT_VERSION = "v2";

/** El prompt del Critic: lo que dijo el cliente, lo que se sabe del proyecto, para quién es y la estimación a auditar. */
export function renderCriticPrompt(
  context: { transcript: string; metadata: ProjectMetadata; tier: Tier; detail_level: DetailLevel; result: EstimationResult },
  version = CRITIC_PROMPT_VERSION,
): RenderedPrompt {
  return render(`critic/${version}`, `critic/${version}`, context);
}

/** El prompt del juez LLM de los evals (evals/judge.ts): el caso golden y la estimación a puntuar. `tier` puede ser "auto". */
export function renderJudgePrompt(context: {
  transcript: string;
  project_type: string;
  detail_level: DetailLevel;
  output_format: string;
  tier: string;
  result: EstimationResult;
}): RenderedPrompt {
  return render("judge/v1", "judge/v1", context);
}

/** El prompt del extractor de project_metadata: los hechos que ya había y el último turno. */
export function renderMetadataExtractionPrompt(context: { previous: ProjectMetadata; transcript: string; result: EstimationResult }): RenderedPrompt {
  return render("metadata_extraction/v1", "metadata_extraction/v1", context);
}

/** El prompt del resumidor: el resumen anterior (null en la primera pasada) y los turnos que salen de la ventana. */
export function renderConversationSummaryPrompt(context: { previous: string | null; turns: readonly Turn[] }): RenderedPrompt {
  return render("conversation_summary/v1", "conversation_summary/v1", context);
}
