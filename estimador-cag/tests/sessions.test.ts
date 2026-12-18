import assert from "node:assert/strict";
import { test } from "node:test";

import { ConversationHistory, EMPTY_METADATA, isEmpty, mergeMetadata, SessionStore } from "../app/sessions.ts";

test("mergeMetadata: lo que no es null sustituye; null conserva lo anterior", () => {
  const previous = { ...EMPTY_METADATA, project_name: "Proyecto Faro", assumed_team_size: 3, agreed_scope: "App de reservas" };
  const merged = mergeMetadata(previous, { ...EMPTY_METADATA, assumed_team_size: 4 });
  assert.deepEqual(merged, { ...previous, assumed_team_size: 4 });
  assert.equal(isEmpty(EMPTY_METADATA), true);
  assert.equal(isEmpty(merged), false);
});

test("mergeMetadata: las tecnologías se acumulan sin repetir, sin distinguir mayúsculas", () => {
  const previous = { ...EMPTY_METADATA, mentioned_technologies: ["React Native", "Firebase"] };
  const merged = mergeMetadata(previous, { ...EMPTY_METADATA, mentioned_technologies: ["firebase", "Stripe", "STRIPE"] });
  assert.deepEqual(merged.mentioned_technologies, ["React Native", "Firebase", "Stripe"]);
});

test("la ventana guarda los últimos maxTurns turnos y el prompt los alterna user/assistant antes del mensaje actual", () => {
  const history = new ConversationHistory(2);
  for (const n of [1, 2, 3]) history.append({ user: `u${n}`, assistant: `a${n}` });
  assert.deepEqual(
    history.turns.map(({ user }) => user),
    ["u2", "u3"],
  );
  const prompt = history.toChatPrompt("system", "u4");
  assert.equal(prompt.system, "system");
  assert.deepEqual(
    prompt.messages.map(({ role, content }) => `${role}:${content}`),
    ["user:u2", "assistant:a2", "user:u3", "assistant:a3", "user:u4"],
  );
});

test("SessionStore crea sesiones vacías con su propio id y las encuentra por él", () => {
  const store = new SessionStore(6);
  const [a, b] = [store.create(), store.create()];
  assert.notEqual(a.id, b.id);
  assert.equal(store.get(a.id), a);
  assert.equal(store.get("no-existe"), undefined);
  assert.deepEqual([a.metadata, a.history.turns.length, a.history.maxTurns], [EMPTY_METADATA, 0, 6]);
});
