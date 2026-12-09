/**
 * Único sitio que sabe dónde viven las plantillas y cómo se renderizan.
 *
 * Cada versión es una carpeta inmutable (estimation/v1/, estimation/v2/…): para cambiar un prompt
 * publicado se copia la carpeta a la versión siguiente. tests/prompts.test.ts congela las publicadas.
 */

import { fileURLToPath } from "node:url";

import nunjucks from "nunjucks";

import type { EstimationRequest } from "../schemas.ts";

export const DEFAULT_PROMPT_VERSION = "v1";

export type RenderedPrompt = { readonly version: string; readonly system: string; readonly user: string };

// Las opciones del Environment de Jinja2 en la versión Python. autoescape va explícito porque Nunjucks
// escapa HTML por defecto y Jinja2 no.
// ponytail: throwOnUndefined (≈ StrictUndefined) solo salta en {{ x }}, no en {% if x %};
// por eso los tests de prompts renderizan cada rama de cada versión.
const env = new nunjucks.Environment(new nunjucks.FileSystemLoader(fileURLToPath(new URL(".", import.meta.url))), {
  autoescape: false,
  throwOnUndefined: true,
  trimBlocks: true,
  lstripBlocks: true,
});

export function renderEstimationPrompt(request: EstimationRequest, version = DEFAULT_PROMPT_VERSION): RenderedPrompt {
  const render = (template: string) => env.render(`estimation/${version}/${template}`, request).trim();
  return { version, system: render("system.j2"), user: render("user.j2") };
}
