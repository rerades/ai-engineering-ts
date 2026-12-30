/**
 * Sesiones conversacionales: el historial (lo que se dijo) y project_metadata (lo que se sabe del proyecto).
 *
 * El historial tiene tres partes: una ventana con los últimos turnos, literales; los turnos anclados, que
 * recogen un compromiso firme (NDA, presupuesto cerrado…) y siguen literales al salir de la ventana; y un
 * resumen acumulado de los demás turnos que salieron. project_metadata no caduca: son los hechos que un
 * segundo LLM extrae de cada turno y que se inyectan en el system, que se regenera en cada turno.
 */

import { randomUUID } from "node:crypto";

import { z } from "@hono/zod-openapi";

import type { TurnObserved } from "./observe.ts";
import type { EstimationResult } from "./schemas.ts";
import type { ChatPrompt } from "./services/providers.ts";

export const ProjectMetadata = z
  .object({
    project_name: z.string().max(120).nullable(),
    assumed_team_size: z.number().int().min(1).max(50).nullable(),
    mentioned_technologies: z.array(z.string()),
    agreed_scope: z.string().max(2000).nullable(),
  })
  .openapi("ProjectMetadata");

export type ProjectMetadata = z.infer<typeof ProjectMetadata>;

export const EMPTY_METADATA: ProjectMetadata = { project_name: null, assumed_team_size: null, mentioned_technologies: [], agreed_scope: null };

export const isEmpty = (metadata: ProjectMetadata) =>
  metadata.project_name === null && metadata.assumed_team_size === null && metadata.mentioned_technologies.length === 0 && metadata.agreed_scope === null;

/**
 * Lo que no es null en `update` sustituye a lo anterior (el extractor puede afinar el nombre o el equipo);
 * las tecnologías se acumulan sin repetir, sin distinguir mayúsculas: mencionar una nueva no borra las demás.
 */
export function mergeMetadata(previous: ProjectMetadata, update: ProjectMetadata): ProjectMetadata {
  const seen = new Set(previous.mentioned_technologies.map((tech) => tech.toLowerCase()));
  const added = update.mentioned_technologies.filter((tech) => {
    const key = tech.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return {
    project_name: update.project_name ?? previous.project_name,
    assumed_team_size: update.assumed_team_size ?? previous.assumed_team_size,
    mentioned_technologies: [...previous.mentioned_technologies, ...added],
    agreed_scope: update.agreed_scope ?? previous.agreed_scope,
  };
}

/** Lo que devuelve el resumidor: el resumen acumulado de los turnos que salieron de la ventana. */
export const ConversationSummary = z.object({ summary: z.string().min(1).max(4000) });

/**
 * Las frases que anclan un turno: un compromiso que el resto de la conversación no puede olvidar. En español
 * (el formulario) y en inglés. Exigen el verbo del compromiso ("firmado el NDA", no solo "NDA"): un falso
 * positivo engorda el prompt para siempre, uno negativo solo manda el turno al resumen.
 */
// ponytail: regex sobre una lista corta; se escapan las paráfrasis ("ya tenemos el papel de confidencialidad").
// Un clasificador LLM (opcional en la versión Python) cuesta una llamada por turno; añadirlo si se escapan muchas.
const ANCHOR_RULES = {
  nda: /\b(?:firm\p{L}*|signed|countersigned)\s+(?:(?:el|un|the|an?|our)\s+)?(?:nda|acuerdo\s+de\s+confidencialidad|non[- ]?disclosure)|\b(?:nda|acuerdo\s+de\s+confidencialidad)\s+(?:ya\s+)?(?:est[áa]\s+|is\s+)?(?:firmado|signed)|\b(?:bajo|under)\s+(?:an?\s+)?nda\b/giu,
  signed_contract:
    /\b(?:firm\p{L}*|signed|countersigned)\s+(?:(?:el|la|un|una|the|an?|our)\s+)?(?:contrato|sow|msa|contract|statement\s+of\s+work)|\b(?:contrato|sow|msa|contract)\s+(?:ya\s+)?(?:est[áa]\s+|is\s+)?(?:firmad[oa]|signed)/giu,
  scope_frozen:
    /\balcance\s+(?:ya\s+)?(?:est[áa]\s+|queda\s+|es\s+)?(?:cerrado|congelado|fijo|fijado|definitivo)|(?:cerrado|congelado|cerramos|congelamos)\s+el\s+alcance|\bscope\s+(?:is\s+)?(?:frozen|locked|final|fixed)/giu,
  budget_locked:
    /\bpresupuesto\s+(?:ya\s+)?(?:est[áa]\s+|queda\s+|es\s+)?(?:cerrado|aprobado|fijo|fijado|congelado|bloqueado)|\b(?:tope|l[íi]mite\s+de\s+presupuesto)\s+(?:de|en)\s+[\d.,]+\s*(?:k|mil)?\s*(?:€|eur)|\bbudget\s+(?:is\s+)?(?:locked|fixed|approved|capped|frozen)|\b(?:budget\s+)?(?:cap|ceiling)\s+(?:of|at)\s+[€$£]?\s?\d/giu,
  compliance: /\b(?:rgpd|gdpr|lopdgdd|hipaa|pci[- ]?dss|iso[- ]?27001|ens)\b|esquema\s+nacional\s+de\s+seguridad/giu,
  deadline_hard:
    /\b(?:fecha\s+(?:l[íi]mite|tope)|plazo)\s+(?:es\s+)?(?:inamovible|innegociable)|\b(?:tiene|tienen|tenemos|debe|deben)\s+que\s+(?:salir|lanzarse|entregarse|estar\s+en\s+producci[óo]n)\s+antes\s+del?\b|\bhard\s+deadline|\bmust\s+(?:go\s+live|ship|launch)\s+(?:by|before)\b/giu,
  explicit_commitment:
    /\bnos\s+(?:hemos\s+)?comprometi(?:mos|do)\s+a|\b(?:el|la)\s+cliente\s+(?:ha\s+)?(?:acept(?:ó|o|ado)|aprob(?:ó|o|ado))|\b(?:we|the\s+(?:client|customer))\s+(?:have\s+|has\s+)?(?:agreed|committed)\s+to\b|\bcontractually\s+(?:bound|required|obliged)/giu,
} satisfies Record<string, RegExp>;

type AnchorRuleName = keyof typeof ANCHOR_RULES;
export const AnchorRule = z.enum(Object.keys(ANCHOR_RULES) as [AnchorRuleName, ...AnchorRuleName[]]).openapi("AnchorRule");
export type AnchorRule = z.infer<typeof AnchorRule>;

const NEGATIONS = new Set(["no", "sin", "ni", "nunca", "jamás", "not", "never", "without"]);

/**
 * Una coincidencia no cuenta si alguna de las tres palabras anteriores, en la misma frase, es una negación
 * ("todavía no hemos firmado el NDA", "we haven't signed the contract", "no aplica el RGPD").
 */
// ponytail: tres palabras de contexto; una negación más lejana ("no sé si os lo dije, pero firmamos el NDA" sí
// ancla, bien) o una doble negación se escapan. Suficiente para no anclar lo que el cliente niega de forma directa.
function negated(text: string, index: number): boolean {
  const clause =
    text
      .slice(0, index)
      .split(/[.;:!?,\n]/)
      .at(-1) ?? "";
  return clause
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .slice(-3)
    .some((word) => NEGATIONS.has(word) || word.endsWith("n't"));
}

/** Las reglas que cumple el texto del cliente, en el orden de la tabla. Vacío: no es un turno anclado. */
export function detectAnchors(text: string): AnchorRule[] {
  return (Object.keys(ANCHOR_RULES) as AnchorRule[]).filter((rule) => [...text.matchAll(ANCHOR_RULES[rule])].some((match) => !negated(text, match.index)));
}

/** Para quién se escribe la estimación: cambia el enfoque del prompt (bloque <audience>, v6). */
export const Tier = z.enum(["executive", "pm", "developer", "default"]).openapi("Tier");
export type Tier = z.infer<typeof Tier>;

/** La regla que decidió el tier: lo que explica en el panel por qué salió ese y no otro. */
export const TierRule = z
  .enum(["explicit_override", "nda_detected", "regulatory_context", "technical_audience", "low_budget_pm", "default"])
  .openapi("TierRule");
export type TierRule = z.infer<typeof TierRule>;

export type TierResolution = { readonly tier: Tier; readonly rule: TierRule };

// Los patrones de la versión Python, más sus equivalentes en español (el formulario es en español).
const NDA = /\b(?:nda|non[- ]?disclosure|confidential|under embargo|legal hold|confidencial(?:idad)?|bajo embargo)\b/i;
const REGULATORY = /\b(?:hipaa|gdpr|sox|pci[- ]?dss|fda|iso[- ]?27001|ccpa|rgpd|lopdgdd)\b/i;
const DEV_KEYWORDS = /\b(?:docker|kubernetes|k8s|microservices?|microservicios?|terraform|iac|helm|grpc|graphql|kafka|airflow|spark|rabbitmq)\b/gi;

/** En orden: la primera que se cumple decide. Si no se cumple ninguna, el tier es default. */
// ponytail: regex sin negación ni contexto ("no hay NDA" también da executive); como en la versión Python.
const TIER_RULES: readonly { name: TierRule; tier: Tier; matches(transcript: string, metadata: ProjectMetadata): boolean }[] = [
  { name: "nda_detected", tier: "executive", matches: (text, { agreed_scope }) => [text, agreed_scope ?? ""].some((t) => NDA.test(t)) },
  {
    name: "regulatory_context",
    tier: "executive",
    matches: (text, { agreed_scope, mentioned_technologies }) => [text, agreed_scope ?? "", ...mentioned_technologies].some((t) => REGULATORY.test(t)),
  },
  // Dos palabras técnicas distintas como mínimo: una sola ("desplegamos con docker") es demasiado ruido.
  { name: "technical_audience", tier: "developer", matches: (text) => new Set(text.match(DEV_KEYWORDS)?.map((word) => word.toLowerCase())).size >= 2 },
  { name: "low_budget_pm", tier: "pm", matches: (_, { assumed_team_size }) => assumed_team_size !== null && assumed_team_size <= 2 },
];

/**
 * El tier del turno: el que elige quien llama (`override`) gana siempre; si no, el de la primera regla que se
 * cumple con la transcripción del turno (con sus adjuntos) y los metadatos acumulados; si no, default.
 */
export function resolveTier(transcript: string, metadata: ProjectMetadata, override?: Tier): TierResolution {
  if (override) return { tier: override, rule: "explicit_override" };
  const rule = TIER_RULES.find(({ matches }) => matches(transcript, metadata));
  return rule ? { tier: rule.tier, rule: rule.name } : { tier: "default", rule: "default" };
}

/**
 * Un turno. `user` y `result` son lo que se envió y lo que respondió el modelo; se guardan en pareja para que al
 * recortar nunca quede un assistant sin su user (los proveedores exigen que alternen). `transcript` es lo que
 * escribió el cliente, con el texto de los adjuntos, sin la plantilla: lo que lee el resumidor. `anchor`, las
 * reglas que cumplió el texto del cliente al crear el turno (sin los adjuntos: un contrato adjunto anclaría
 * 20.000 caracteres para siempre).
 */
export type Turn = {
  readonly user: string;
  readonly result: EstimationResult;
  readonly transcript: string;
  readonly anchor: readonly AnchorRule[];
};

/**
 * La ventana de los últimos `maxTurns` turnos, los anclados que ya salieron de ella y el resumen de los demás.
 * No llama a ningún LLM: append devuelve los turnos que salen y el servicio decide qué hacer con ellos.
 */
// ponytail: la ventana cuenta turnos, no tokens, y los anclados no salen nunca; con muchos anclajes o adjuntos
// grandes el prompt crece sin tope. Contar tokens o limitar los anclados si se acerca al contexto del modelo.
export class ConversationHistory {
  readonly maxTurns: number;
  /** El resumen acumulado de los turnos normales que salieron de la ventana; null hasta que sale el primero. */
  summary: string | null = null;
  #anchors: Turn[] = [];
  #turns: Turn[] = [];

  constructor(maxTurns: number) {
    this.maxTurns = maxTurns;
  }

  get turns(): readonly Turn[] {
    return this.#turns;
  }

  get anchors(): readonly Turn[] {
    return this.#anchors;
  }

  /**
   * Añade el turno a la ventana. Los que ya no caben salen por el principio: los anclados pasan a `anchors`, en
   * orden, y los demás se devuelven para que el servicio los resuma.
   */
  append(turn: Turn): Turn[] {
    const all = [...this.#turns, turn];
    const evicted = all.slice(0, -this.maxTurns);
    this.#turns = all.slice(-this.maxTurns);
    this.#anchors.push(...evicted.filter(({ anchor }) => anchor.length > 0));
    return evicted.filter(({ anchor }) => anchor.length === 0);
  }

  /**
   * Lo que recibe el proveedor: el system, los turnos anclados, los de la ventana y el mensaje actual. Todo son
   * parejas user/assistant, así que los roles alternan. El resumen no va aquí: va en el system (prompt v5 y siguientes).
   */
  toChatPrompt(system: string, user: string, withAnchors = true): ChatPrompt {
    return {
      system,
      messages: [
        ...[...(withAnchors ? this.#anchors : []), ...this.#turns].flatMap(({ user, result }) => [
          { role: "user" as const, content: user },
          { role: "assistant" as const, content: JSON.stringify(result) },
        ]),
        { role: "user", content: user },
      ],
    };
  }
}

/**
 * `tier`: el que se resolvió en el último turno y la regla que lo decidió; null hasta el primero. `lastObserved`: lo
 * que costó y tardó el último turno, con cada llamada (app/observe.ts); null hasta el primero.
 */
export type Session = {
  readonly id: string;
  readonly history: ConversationHistory;
  metadata: ProjectMetadata;
  tier: TierResolution | null;
  lastObserved: TurnObserved | null;
};

/**
 * Las sesiones viven en la memoria del proceso: se pierden al reiniciar y, con varios procesos, cada uno
 * tendría su propio mapa (un turno que cae en otro proceso no encuentra la sesión). En esta fase se acepta;
 * la persistencia llega en la sesión en directo.
 */
// ponytail: nunca se borra una sesión; añadir TTL o LRU cuando la memoria del proceso importe.
export class SessionStore {
  readonly #sessions = new Map<string, Session>();
  readonly #maxTurns: number;

  constructor(maxTurns: number) {
    this.#maxTurns = maxTurns;
  }

  create(): Session {
    const session: Session = { id: randomUUID(), history: new ConversationHistory(this.#maxTurns), metadata: EMPTY_METADATA, tier: null, lastObserved: null };
    this.#sessions.set(session.id, session);
    return session;
  }

  get(id: string): Session | undefined {
    return this.#sessions.get(id);
  }
}
