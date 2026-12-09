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
import type { EstimationRequest } from "../schemas.ts";

export const DEFAULT_PROMPT_VERSION = "v1";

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

export function renderEstimationPrompt(request: EstimationRequest, version = DEFAULT_PROMPT_VERSION): RenderedPrompt {
  const render = (template: string) => env.render(`estimation/${version}/${template}`, request).trim();
  const [system, user] = [render("system.j2"), render("user.j2")];
  const hash = createHash("sha256").update(JSON.stringify([system, user])).digest("hex").slice(0, 16);
  log("info", "prompt_rendered", { prompt_version: version, prompt_hash: hash, system_chars: system.length, user_chars: user.length });
  return { version, system, user, hash };
}
