/**
 * Sesiones conversacionales: el historial (lo que se dijo) y project_metadata (lo que se sabe del proyecto).
 *
 * El historial es una ventana de los últimos turnos: el modelo ve las conversaciones recientes tal cual y
 * olvida las antiguas. project_metadata no caduca: son los hechos que un segundo LLM extrae de cada turno
 * y que se inyectan en el system, que se regenera en cada turno. Así un dato del primer turno (el nombre del
 * proyecto) sigue en el prompt aunque su turno haya salido de la ventana.
 */

import { randomUUID } from "node:crypto";

import { z } from "@hono/zod-openapi";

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

/** Un turno: lo que se envió como user y lo que respondió el modelo. Se guardan en pareja para que al
 * recortar la ventana nunca quede un assistant sin su user (los proveedores exigen que alternen). */
export type Turn = { readonly user: string; readonly assistant: string };

// ponytail: la ventana cuenta turnos, no tokens; con adjuntos grandes un turno pesa mucho. Contar tokens
// (o resumir lo que sale de la ventana) si el prompt empieza a acercarse al contexto del modelo.
export class ConversationHistory {
  readonly maxTurns: number;
  #turns: Turn[] = [];

  constructor(maxTurns: number) {
    this.maxTurns = maxTurns;
  }

  get turns(): readonly Turn[] {
    return this.#turns;
  }

  /** Añade el turno y descarta los más antiguos que no caben en la ventana. */
  append(turn: Turn): void {
    this.#turns = [...this.#turns, turn].slice(-this.maxTurns);
  }

  /** El system de este turno, los turnos de la ventana y el mensaje actual: lo que recibe el proveedor. */
  toChatPrompt(system: string, user: string): ChatPrompt {
    return {
      system,
      messages: [
        ...this.#turns.flatMap(({ user, assistant }) => [
          { role: "user" as const, content: user },
          { role: "assistant" as const, content: assistant },
        ]),
        { role: "user", content: user },
      ],
    };
  }
}

export type Session = { readonly id: string; readonly history: ConversationHistory; metadata: ProjectMetadata };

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
    const session: Session = { id: randomUUID(), history: new ConversationHistory(this.#maxTurns), metadata: EMPTY_METADATA };
    this.#sessions.set(session.id, session);
    return session;
  }

  get(id: string): Session | undefined {
    return this.#sessions.get(id);
  }
}
