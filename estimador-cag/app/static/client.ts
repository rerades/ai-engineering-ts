/// <reference lib="dom" />
/**
 * Estimador conversacional. El servidor lo sirve como /client.js quitándole los tipos
 * (stripTypeScriptTypes), así que solo admite sintaxis borrable: nada de enum ni namespace.
 * Los tipos salen del mismo contrato que valida el servicio.
 */

import type { SessionState } from "../routers/sessions.ts";
import type { AnchorRule, Tier, TierRule } from "../sessions.ts";
import type {
  AcbResponse,
  BossDecision,
  BossTrace,
  CacheKind,
  CriticFeedback,
  DetailLevel,
  EstimationResponse,
  EstimationResult,
  OutputFormat,
  Phase,
  ProjectType,
} from "../schemas.ts";

// 422: lista de campos; 400 (guardarraíl): {reason, message}; 404, 413, 415, 502 y 503: texto.
type ErrorBody = { detail: string | { reason: string; message: string } | { loc: (string | number)[]; msg: string }[] };

const API = "/api/v1";
// Como st.session_state: la sesión sobrevive a recargar la pestaña, no a cerrarla.
const SESSION_KEY = "estimador-session-id";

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

// Etiqueta para las métricas y aviso sobre la respuesta. Solo el primer turno de una conversación usa la caché.
const CACHE_LABELS = {
  exact: ["exacta", "Respuesta de la caché exacta: esta misma petición ya se había estimado."],
  semantic: ["semántica", "Respuesta de la caché semántica: es la estimación de una petición parecida."],
} satisfies Record<CacheKind, [label: string, notice: string]>;

// Por qué se ancló un turno: el nombre de cada regla de app/sessions.ts.
const ANCHOR_LABELS = {
  nda: "NDA firmado",
  signed_contract: "contrato firmado",
  scope_frozen: "alcance cerrado",
  budget_locked: "presupuesto cerrado",
  compliance: "normativa",
  deadline_hard: "fecha inamovible",
  explicit_commitment: "compromiso explícito",
} satisfies Record<AnchorRule, string>;

// El tier: para quién es la estimación. "Automático" no manda el campo y lo deciden las reglas.
const TIERS = {
  executive: "Dirección",
  pm: "Jefe de proyecto",
  developer: "Equipo técnico",
  default: "General",
} satisfies Record<Tier, string>;

// Por qué salió ese tier: el nombre de cada regla de resolveTier.
const TIER_RULES = {
  explicit_override: "elegido a mano",
  nda_detected: "NDA o confidencialidad",
  regulatory_context: "normativa",
  technical_audience: "vocabulario técnico",
  low_budget_pm: "equipo de 1 o 2 personas",
  default: "ninguna regla",
} satisfies Record<TierRule, string>;

// Actor-Critic-Boss: qué dijo el Critic en cada ronda y qué decidió el Boss.
const VERDICTS = {
  accept: "acepta",
  needs_iteration: "pide otra vuelta",
  reject: "rechaza",
} satisfies Record<CriticFeedback["verdict"], string>;

const DECISIONS = {
  accept: "aceptado",
  iterate: "otra ronda",
  synthesize: "último borrador con salvedades",
} satisfies Record<BossDecision, string>;

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
// Todo el texto del modelo entra como textContent: nada de innerHTML, no hace falta sanear.
function el(tag: string, text?: string | number, ...children: Node[]): HTMLElement {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = String(text);
  node.append(...children);
  return node;
}
const withClass = (node: HTMLElement, className: string) => Object.assign(node, { className });

const euros = (value: number) => `${value.toLocaleString("es-ES")} €`;
const hours = (value: number) => `${value.toLocaleString("es-ES")} h`;

const LOW_CONFIDENCE = 30; // como LOW_CONFIDENCE_THRESHOLD en app/schemas.ts

function phasesTable({ phases, total_hours, total_cost_eur }: EstimationResult): HTMLElement {
  const row = (cells: string[], cell = "td") => el("tr", undefined, ...cells.map((value) => el(cell, value)));
  return el(
    "table",
    undefined,
    el("thead", undefined, row(["Fase", "Horas", "Coste", "Qué incluye"], "th")),
    el("tbody", undefined, ...phases.map(({ name, hours: h, cost_eur, summary }: Phase) => row([name, hours(h), euros(cost_eur), summary]))),
    el("tfoot", undefined, row(["Total", hours(total_hours), euros(total_cost_eur), ""], "th")),
  );
}

function lineItems({ phases }: EstimationResult): HTMLElement {
  return el(
    "ol",
    undefined,
    ...phases.map(({ name, hours: h, cost_eur, summary }) => el("li", undefined, el("strong", `${name}: ${hours(h)} (${euros(cost_eur)})`), el("p", summary))),
  );
}

/** El resultado según el formato pedido. narrative pone el resumen en párrafos y deja las fases plegadas. */
function renderResult(result: EstimationResult, format: OutputFormat): Node[] {
  const bar = Object.assign(document.createElement("progress"), { max: 100, value: result.confidence_pct });
  const nodes: Node[] = [withClass(el("p", `Confianza: ${result.confidence_pct} % `, bar), "caption")];
  if (result.confidence_pct < LOW_CONFIDENCE) nodes.push(withClass(el("p", "Out of scope: el modelo no ve aquí un proyecto que pueda estimar."), "warning"));
  nodes.push(...result.summary.split(/\n+/).map((paragraph) => el("p", paragraph)));
  nodes.push(
    format === "phases_table"
      ? phasesTable(result)
      : format === "line_items"
        ? lineItems(result)
        : el("details", undefined, el("summary", "Fases"), phasesTable(result)),
  );
  nodes.push(el("p", undefined, el("strong", `Total: ${hours(result.total_hours)} · ${euros(result.total_cost_eur)}`)));
  nodes.push(el("p", `Duración: ${result.duration_weeks} semanas`), el("p", `Equipo: ${result.team}`));
  return nodes;
}

/** El rastro del Boss, plegado bajo la respuesta: una línea por ronda con el veredicto, la confianza y los issues. */
function renderTrace({ iterations, final_decision, iterations_run }: BossTrace): HTMLElement {
  const rounds = iterations.map(({ iteration, critic_verdict, critic_confidence, decision_after, issue_summary }) =>
    el(
      "li",
      `Ronda ${iteration + 1}: el Critic ${VERDICTS[critic_verdict]} (confianza ${critic_confidence} %) → ${DECISIONS[decision_after]}`,
      ...(issue_summary.length ? [el("ul", undefined, ...issue_summary.map((issue) => el("li", issue)))] : []),
    ),
  );
  const title = `Revisión del Critic: ${DECISIONS[final_decision]} tras ${iterations_run} ${iterations_run === 1 ? "ronda" : "rondas"}`;
  return withClass(el("details", undefined, el("summary", title), el("ol", undefined, ...rounds)), "caption");
}

const form = $<HTMLFormElement>("form");
const thread = $("thread");

function fillSelect(name: string, labels: Record<string, string>): void {
  const select = form.elements.namedItem(name) as HTMLSelectElement;
  select.append(...Object.entries(labels).map(([value, label]) => new Option(label, value)));
}

function errorMessage({ detail }: ErrorBody): string {
  if (typeof detail === "string") return detail;
  if (!Array.isArray(detail)) return detail.message;
  return detail.map(({ loc, msg }) => `${loc.at(-1)}: ${msg}`).join("\n");
}

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${API}${path}`, init);
  if (!response.ok) throw Object.assign(new Error(errorMessage((await response.json()) as ErrorBody)), { status: response.status });
  return (await response.json()) as T;
}

/** La memoria (project_metadata) y el historial (ventana, resumen y anclados), que son cosas distintas. */
function renderSession({ project_metadata: metadata, turns, max_turns, summary, anchors, last_resolved_tier, last_tier_rule }: SessionState): void {
  const facts: [string, string | null][] = [
    ["Proyecto", metadata.project_name],
    ["Equipo", metadata.assumed_team_size === null ? null : `${metadata.assumed_team_size} personas`],
    ["Tecnologías", metadata.mentioned_technologies.join(", ") || null],
    ["Alcance", metadata.agreed_scope],
  ];
  $("memory").replaceChildren(...facts.map(([label, value]) => el("div", undefined, el("dt", label), el("dd", value ?? "—"))));
  $("history").textContent = `${turns} / ${max_turns} turnos`;
  $("summary").textContent = summary ?? "—";
  $("tier").textContent = last_resolved_tier && last_tier_rule ? `${TIERS[last_resolved_tier]} · ${last_tier_rule} (${TIER_RULES[last_tier_rule]})` : "—";
  $("anchors").replaceChildren(
    ...(anchors.length
      ? anchors.map(({ rules }, index) => el("li", `Anclado ${index + 1}: ${rules.map((rule) => ANCHOR_LABELS[rule]).join(", ")}`))
      : [el("li", "—")]),
  );
}

let sessionId = "";

async function startSession(): Promise<void> {
  ({ session_id: sessionId } = await api<{ session_id: string }>("/sessions", { method: "POST" }));
  sessionStorage.setItem(SESSION_KEY, sessionId);
  thread.replaceChildren();
  renderSession(await api<SessionState>(`/sessions/${sessionId}`));
}

/** Retoma la sesión de esta pestaña si el servidor aún la tiene (no la tiene si se reinició); si no, una nueva. */
async function resumeSession(): Promise<void> {
  const saved = sessionStorage.getItem(SESSION_KEY);
  if (saved) {
    try {
      const state = await api<SessionState>(`/sessions/${saved}`);
      sessionId = saved;
      renderSession(state);
      if (state.turns > 0)
        thread.append(withClass(el("p", `Conversación retomada: el servidor recuerda ${state.turns} turnos, aunque aquí no se vean.`), "caption"));
      return;
    } catch {
      // ya no existe: se empieza otra
    }
  }
  await startSession();
}

function renderMetrics(rows: [label: string, value: string][]): void {
  $("metrics").replaceChildren(...rows.map(([label, value]) => withClass(el("div", undefined, el("span", label), el("strong", value)), "metric")));
}

// El evento submit solo llega si el navegador ya validó required, minlength y maxlength.
form.addEventListener("submit", async (event) => {
  event.preventDefault();
  const submit = $<HTMLButtonElement>("submit");
  const body = new FormData(form);
  if (!body.get("tier")) body.delete("tier"); // Automático
  const acb = body.has("acb");
  body.delete("acb");
  const transcript = String(body.get("transcript"));
  const format = String(body.get("output_format")) as OutputFormat;
  const files = body.getAll("attachments").flatMap((file) => (file instanceof File && file.name ? [file.name] : []));

  const answer = withClass(el("div", "Estimando…"), "assistant");
  const user = withClass(el("div", undefined, el("p", transcript)), "user");
  if (files.length) user.append(withClass(el("p", `📎 ${files.join(", ")}`), "caption"));
  thread.append(user, answer);
  answer.scrollIntoView({ behavior: "smooth" });

  const started = performance.now();
  submit.disabled = true;
  try {
    const response = await api<EstimationResponse | AcbResponse>(`/sessions/${sessionId}/${acb ? "estimate-acb" : "estimate"}`, { method: "POST", body });
    answer.replaceChildren(...renderResult(response.result, format));
    if ("acb" in response) answer.append(renderTrace(response.acb));
    if (response.cached) answer.prepend(withClass(el("p", CACHE_LABELS[response.cached][1]), "caption"));
    // Solo se vacían el texto y los adjuntos: los selects se quedan como estaban para el turno siguiente.
    for (const name of ["transcript", "attachments"]) (form.elements.namedItem(name) as HTMLInputElement).value = "";
    renderSession(await api<SessionState>(`/sessions/${sessionId}`));
    renderMetrics([
      ["Versión del prompt", response.prompt_version],
      ["Caché", response.cached ? CACHE_LABELS[response.cached][0] : "no"],
      ["Tiempo total", `${((performance.now() - started) / 1000).toFixed(1)} s`],
      [
        "Actor-Critic-Boss",
        "acb" in response ? `${response.acb.final_decision} · ${response.acb.iterations_run} ${response.acb.iterations_run === 1 ? "ronda" : "rondas"}` : "no",
      ],
    ]);
  } catch (error) {
    const lost = (error as { status?: number }).status === 404;
    answer.className = "assistant error";
    answer.textContent = lost ? "El servidor ya no tiene esta sesión (¿se reinició?). Empieza una nueva conversación." : String((error as Error).message);
  } finally {
    submit.disabled = false;
  }
});

$("new-session").addEventListener("click", () => {
  startSession().catch((error) => alert(String(error)));
  $("metrics").replaceChildren(withClass(el("p", "Aún no hay llamadas en esta conversación."), "caption"));
});

fillSelect("project_type", PROJECT_TYPES);
fillSelect("detail_level", DETAIL_LEVELS);
fillSelect("output_format", OUTPUT_FORMATS);
fillSelect("tier", TIERS);
resumeSession().catch((error) => alert(String(error)));
