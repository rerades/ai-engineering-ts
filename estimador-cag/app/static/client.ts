/// <reference lib="dom" />
/**
 * Formulario del estimador. El servidor lo sirve como /client.js quitándole los tipos
 * (stripTypeScriptTypes), así que solo admite sintaxis borrable: nada de enum ni namespace.
 * Los tipos salen de app/schemas.ts, el mismo contrato que valida el servicio.
 */

import type { CAGContext, DetailLevel, EstimationRequest, EstimationResponse, OutputFormat, ProjectType } from "../schemas.ts";

declare const marked: { parse(markdown: string): string };
declare const DOMPurify: { sanitize(html: string): string };

type ErrorBody = { detail: string | { loc: (string | number)[]; msg: string }[] };

const API = "/api/v1";

// `satisfies` obliga a tener una etiqueta por cada valor del enum: si el servicio añade uno, tsc falla aquí.
const PROJECT_TYPES = {
  mobile_app: "App móvil",
  web_saas: "Web SaaS",
  internal_tool: "Herramienta interna",
  data_pipeline: "Pipeline de datos",
} satisfies Record<ProjectType, string>;

const DETAIL_LEVELS = {
  summary: "Resumen",
  medium: "Medio",
  detailed: "Detallado",
} satisfies Record<DetailLevel, string>;

const OUTPUT_FORMATS = {
  phases_table: "Tabla por fases",
  line_items: "Partidas",
  narrative: "Narrativo",
} satisfies Record<OutputFormat, string>;

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const markdown = (text: string) => DOMPurify.sanitize(marked.parse(text));

const form = $<HTMLFormElement>("form");

function fillSelect(name: keyof EstimationRequest, labels: Record<string, string>): void {
  const select = form.elements.namedItem(name) as HTMLSelectElement;
  select.append(...Object.entries(labels).map(([value, label]) => new Option(label, value)));
}

function readRequest(): EstimationRequest {
  const data = new FormData(form);
  const field = (name: keyof EstimationRequest) => String(data.get(name));
  // Los <select> solo ofrecen valores de los enums, y el servicio vuelve a validarlo todo.
  return {
    description: field("description"),
    project_type: field("project_type") as ProjectType,
    detail_level: field("detail_level") as DetailLevel,
    output_format: field("output_format") as OutputFormat,
  };
}

function errorMessage({ detail }: ErrorBody): string {
  if (typeof detail === "string") return detail;
  return detail.map(({ loc, msg }) => `${loc.at(-1)}: ${msg}`).join("\n");
}

async function estimate(request: EstimationRequest): Promise<EstimationResponse> {
  const response = await fetch(`${API}/estimate`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(request),
  });
  const body: unknown = await response.json();
  if (!response.ok) throw new Error(errorMessage(body as ErrorBody));
  return body as EstimationResponse;
}

function renderMetrics(rows: [label: string, value: string][]): void {
  $("metrics").replaceChildren(
    ...rows.map(([label, value]) => {
      const metric = document.createElement("div");
      metric.className = "metric";
      metric.append(Object.assign(document.createElement("span"), { textContent: label }));
      metric.append(Object.assign(document.createElement("strong"), { textContent: value }));
      return metric;
    }),
  );
}

async function loadContext(): Promise<void> {
  const context = (await (await fetch(`${API}/context`)).json()) as CAGContext;
  $("system-instructions").textContent = context.system_instructions;
  $("system-prompt").textContent = context.system_prompt;
  $("examples-title").textContent = `Estimaciones de ejemplo (${context.examples.length})`;
  context.examples.forEach((example, index) => {
    const details = document.createElement("details");
    details.innerHTML =
      `<summary>Ejemplo ${index + 1}</summary>` + markdown(`**Reunión:** ${example.meeting_summary}\n\n${example.estimation}`);
    $("examples").append(details);
  });
}

// El evento submit solo llega si el navegador ya validó required, minlength y maxlength.
form.addEventListener("submit", async (event) => {
  event.preventDefault();
  const submit = $<HTMLButtonElement>("submit");
  const result = $("result");
  const started = performance.now();
  submit.disabled = true;
  result.className = "";
  result.textContent = "Estimando…";
  try {
    const response = await estimate(readRequest());
    result.innerHTML = markdown(response.text);
    renderMetrics([
      ["Versión del prompt", response.prompt_version],
      ["Tiempo de respuesta", `${((performance.now() - started) / 1000).toFixed(1)} s`],
    ]);
  } catch (error) {
    result.className = "error";
    result.textContent = error instanceof Error ? error.message : String(error);
  } finally {
    submit.disabled = false;
  }
});

fillSelect("project_type", PROJECT_TYPES);
fillSelect("detail_level", DETAIL_LEVELS);
fillSelect("output_format", OUTPUT_FORMATS);
loadContext();
