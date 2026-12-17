/// <reference lib="dom" />
/**
 * Formulario del estimador. El servidor lo sirve como /client.js quitándole los tipos
 * (stripTypeScriptTypes), así que solo admite sintaxis borrable: nada de enum ni namespace.
 * Los tipos salen de app/schemas.ts, el mismo contrato que valida el servicio.
 */

import type { DetailLevel, EstimationRequest, EstimationResponse, EstimationResult, OutputFormat, ProjectType, PromptPreview } from "../schemas.ts";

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
// Todo el texto del modelo entra como textContent: nada de innerHTML, no hace falta sanear.
function el(tag: string, text?: string | number, ...children: Node[]): HTMLElement {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = String(text);
  node.append(...children);
  return node;
}

const euros = (value: number) => `${value.toLocaleString("es-ES")} €`;
const hours = (value: number) => `${value.toLocaleString("es-ES")} h`;
const CACHED = { exact: "caché exacta", semantic: "caché semántica" } as const;

function phasesTable({ phases, total_hours, total_cost_eur }: EstimationResult): HTMLElement {
  const row = (cells: (string | number)[], cell = "td") => el("tr", undefined, ...cells.map((value) => el(cell, value)));
  return el(
    "table",
    undefined,
    el("thead", undefined, row(["Fase", "Horas", "Coste", "Qué incluye"], "th")),
    el("tbody", undefined, ...phases.map(({ name, hours: h, cost_eur, summary }) => row([name, hours(h), euros(cost_eur), summary]))),
    el("tfoot", undefined, row(["Total", hours(total_hours), euros(total_cost_eur), ""], "th")),
  );
}

function lineItems({ phases }: EstimationResult): HTMLElement {
  return el("ol", undefined, ...phases.map(({ name, hours: h, cost_eur, summary }) => el("li", undefined, el("strong", `${name}: ${hours(h)} (${euros(cost_eur)})`), el("p", summary))));
}

/** El resultado según el formato pedido; narrative pone el resumen en párrafos y deja las fases plegadas. */
function renderResult({ result, cached }: EstimationResponse, format: OutputFormat): Node[] {
  const paragraphs = result.summary.split(/\n+/).map((paragraph) => el("p", paragraph));
  const badges = el("p", undefined, el("span", `Confianza: ${result.confidence_pct} %`));
  if (cached) badges.append(" · ", el("span", CACHED[cached]));
  badges.className = "caption";
  const phases =
    format === "phases_table"
      ? phasesTable(result)
      : format === "line_items"
        ? lineItems(result)
        : el("details", undefined, el("summary", "Fases"), phasesTable(result));
  const totals = el("p", undefined, el("strong", `Total: ${hours(result.total_hours)} · ${euros(result.total_cost_eur)}`));
  return [badges, ...paragraphs, phases, totals, el("p", `Duración: ${result.duration_weeks} semanas`), el("p", `Equipo: ${result.team}`)];
}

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

async function post(path: "/estimate/stream" | "/prompt", request: EstimationRequest): Promise<Response> {
  const response = await fetch(`${API}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(request),
  });
  if (!response.ok) throw new Error(errorMessage((await response.json()) as ErrorBody));
  return response;
}

type SseEvent =
  | { event: "done"; data: EstimationResponse }
  | { event: "error"; data: { status: 502 | 503; detail: string } };

// Cada evento SSE es un bloque "event: …\ndata: …" terminado en línea en blanco.
async function* sseEvents(response: Response): AsyncGenerator<SseEvent> {
  const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return;
    buffer += value;
    let end;
    while ((end = buffer.indexOf("\n\n")) !== -1) {
      const block = buffer.slice(0, end);
      buffer = buffer.slice(end + 2);
      const event = /^event: (.*)$/m.exec(block)?.[1];
      const data = /^data: (.*)$/m.exec(block)?.[1];
      if (event && data) yield { event, data: JSON.parse(data) } as SseEvent;
    }
  }
}

async function showPrompt(request: EstimationRequest): Promise<void> {
  const prompt = (await (await post("/prompt", request)).json()) as PromptPreview;
  $("prompt-user").textContent = prompt.user;
  $("prompt-system").textContent = prompt.system;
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
    const request = readRequest();
    showPrompt(request).catch(console.error); // no llama al modelo: responde al instante
    const seconds = () => `${((performance.now() - started) / 1000).toFixed(1)} s`;
    for await (const { event, data } of sseEvents(await post("/estimate/stream", request))) {
      if (event === "error") throw new Error(data.detail);
      result.replaceChildren(...renderResult(data, request.output_format));
      renderMetrics([
        ["Versión del prompt", data.prompt_version],
        ["Caché", data.cached ? CACHED[data.cached] : "no"],
        ["Tiempo de respuesta", seconds()],
      ]);
    }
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
