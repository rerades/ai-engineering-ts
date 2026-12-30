/**
 * El proveedor de `--dry-run`: respuestas deterministas que cumplen cada esquema y un uso sintético proporcional al
 * prompt, para recorrer todo el pipeline (turnos, observación, CSV, informe) sin llamar a ningún LLM. Lo que mide un
 * dry-run es la tubería, no el modelo: sus curvas no dicen nada del CAG.
 */

import { setTimeout as sleep } from "node:timers/promises";

import type { z } from "zod";

import { startWire } from "../../app/observe.ts";
import { CriticFeedback, PHASE_COUNT } from "../../app/schemas.ts";
import type { ChatPrompt, Completion, Provider, StreamItem } from "../../app/services/providers.ts";
import { ConversationSummary, ProjectMetadata } from "../../app/sessions.ts";

// El precio de gpt-4o-mini por millón de tokens, para que las cifras tengan el orden de magnitud de un run real.
const USD_PER_INPUT_TOKEN = 0.15 / 1e6;
const USD_PER_OUTPUT_TOKEN = 0.6 / 1e6;
const tokens = (text: string) => Math.ceil(text.length / 4);

const TECHNOLOGIES = ["React Native", "Flutter", "MongoDB", "Node", "Angular", "Android", "iPhone", "A3", "CSV", "Excel", "YouTube", "Bizum", "QR", "SMS"];
const PROJECT_NAME = /(?:proyecto|nombre:)\s+(\p{Lu}\p{L}+(?:\s\p{Lu}\p{L}+)?)/u;

/** El contenido de cada <tag>…</tag> del texto. */
const blocks = (text: string, tag: string) => [...text.matchAll(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`, "g"))].map((match) => match[1] ?? "");

/** Sin etiquetas ni saltos repetidos: el texto de un prompt como lo "leería" el modelo falso. */
const plain = (text: string) =>
  text
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();

function respond({ system, messages }: ChatPrompt, format: z.ZodType): string {
  const user = messages.at(-1)?.content ?? "";
  if (format === ProjectMetadata) {
    const transcript = blocks(user, "texto_del_cliente").join(" ");
    return JSON.stringify({
      project_name: PROJECT_NAME.exec(transcript)?.[1] ?? null,
      assumed_team_size: null,
      mentioned_technologies: TECHNOLOGIES.filter((tech) => transcript.includes(tech)),
      agreed_scope: null,
    });
  }
  // El resumen anterior más lo que dijo el cliente en los turnos que salen, recortado por el principio: lo más
  // antiguo se pierde primero, como en un resumidor que no cabe.
  if (format === ConversationSummary) {
    const first = messages[0]?.content ?? "";
    const summary = plain([...blocks(first, "resumen_anterior"), ...blocks(first, "texto_del_cliente")].join(" ")).slice(-3990);
    return JSON.stringify({ summary: summary || "Sin contenido." });
  }
  if (format === CriticFeedback) return JSON.stringify({ verdict: "accept", issues: [], confidence_in_review: 90 });

  // Una estimación de 5 fases (vale para summary y medium) que crece con el prompt, y un summary con su final.
  const all = plain([system, ...messages.map(({ content }) => content)].join(" "));
  const [phaseCount] = PHASE_COUNT.medium;
  const hours = 20 + Math.round(all.length / 500);
  const phases = Array.from({ length: phaseCount }, (_, i) => ({
    name: `Fase ${i + 1}`,
    hours,
    cost_eur: hours * 50,
    summary: `Trabajo de la fase ${i + 1} del proyecto.`,
  }));
  return JSON.stringify({
    summary: `Dry-run: ${all.slice(-1400)}`,
    confidence_pct: 80,
    phases,
    total_hours: hours * phaseCount,
    total_cost_eur: hours * 50 * phaseCount,
    duration_weeks: Math.min(104, 2 + Math.round(hours / 10)),
    team: "2 desarrolladores full-stack (dry-run)",
  });
}

/** Responde de golpe, tarda 1 ms por cada 1.000 tokens de entrada y deja un Wire sintético (HTTP 200, sin cabeceras). */
export class DryRunProvider implements Provider {
  readonly label = "dry-run:fake-gpt-4o-mini";

  async *stream(prompt: ChatPrompt, format: z.ZodType): AsyncGenerator<StreamItem> {
    const sent = [{ role: "system", content: prompt.system }, ...prompt.messages];
    const wire = startWire(sent);
    const text = respond(prompt, format);
    const inputTokens = tokens(JSON.stringify(sent));
    const outputTokens = tokens(text);
    await sleep(Math.round(inputTokens / 1000));
    yield { kind: "text", text };
    const usage = { prompt_tokens: inputTokens, completion_tokens: outputTokens, total_tokens: inputTokens + outputTokens };
    const completion: Completion = {
      text,
      provider: "openai",
      model: "dry-run-gpt-4o-mini",
      inputTokens,
      outputTokens,
      costUsd: inputTokens * USD_PER_INPUT_TOKEN + outputTokens * USD_PER_OUTPUT_TOKEN,
      cached: false,
      wire: { ...wire(undefined, usage, 0), http_status: 200 },
    };
    yield { kind: "done", completion };
  }
}
