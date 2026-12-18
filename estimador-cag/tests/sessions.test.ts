import assert from "node:assert/strict";
import { test } from "node:test";

import { type AnchorRule, ConversationHistory, detectAnchors, EMPTY_METADATA, isEmpty, mergeMetadata, SessionStore, type Turn } from "../app/sessions.ts";
import { FAKE_RESULT } from "./fake-provider.ts";

/** El turno n: su user es "un" y su respuesta, FAKE_RESULT con el resumen "an". Anclado si se le dan reglas. */
const turn = (n: number, anchor: AnchorRule[] = []): Turn => ({ user: `u${n}`, result: { ...FAKE_RESULT, summary: `a${n}` }, transcript: `t${n}`, anchor });
/** Los mensajes como "rol:n": el número del turno del que sale cada uno. */
const roles = (history: ConversationHistory, current: string) =>
  history.toChatPrompt("system", current).messages.map(({ role, content }) => `${role}:${role === "user" ? content : JSON.parse(content).summary}`);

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
  for (const n of [1, 2, 3]) history.append(turn(n));
  assert.deepEqual(
    history.turns.map(({ user }) => user),
    ["u2", "u3"],
  );
  const prompt = history.toChatPrompt("system", "u4");
  assert.equal(prompt.system, "system");
  assert.equal(prompt.messages[1]!.content, JSON.stringify({ ...FAKE_RESULT, summary: "a2" }), "el assistant es el JSON del resultado");
  assert.deepEqual(roles(history, "u4"), ["user:u2", "assistant:a2", "user:u3", "assistant:a3", "user:u4"]);
});

test("append devuelve justo los turnos normales que salen; los anclados pasan a anchors, en orden, y no salen nunca", () => {
  const history = new ConversationHistory(2);
  const evicted = [1, 2, 3, 4, 5, 6].map((n) => history.append(turn(n, n === 2 || n === 4 ? ["nda"] : [])));
  assert.deepEqual(
    evicted.map((turns) => turns.map(({ user }) => user)),
    [[], [], ["u1"], [], ["u3"], []],
  );
  assert.deepEqual(
    history.anchors.map(({ user, anchor }) => [user, anchor]),
    [
      ["u2", ["nda"]],
      ["u4", ["nda"]],
    ],
  );
  assert.deepEqual(
    history.turns.map(({ user }) => user),
    ["u5", "u6"],
    "la ventana sigue teniendo maxTurns turnos",
  );
  assert.equal(history.summary, null, "la historia no resume: eso lo hace el servicio con lo que devuelve append");
});

test("toChatPrompt: anclados, ventana y mensaje actual, siempre alternando user/assistant", () => {
  const history = new ConversationHistory(1);
  for (const n of [1, 2, 3, 4]) history.append(turn(n, n === 2 ? ["budget_locked"] : []));
  const messages = roles(history, "u5");
  assert.deepEqual(messages, ["user:u2", "assistant:a2", "user:u4", "assistant:a4", "user:u5"]);
  messages.forEach((message, index) => assert.ok(message.startsWith(index % 2 === 0 ? "user:" : "assistant:"), messages.join(" ")));
});

// Lo que tiene que anclar (con la regla que lo ancla) y lo que no: frases sueltas, negadas o sin el verbo del compromiso.
const ANCHORED: [string, AnchorRule][] = [
  ["Hemos firmado el NDA y el presupuesto está cerrado en 30.000 €", "nda"],
  ["Hemos firmado el NDA y el presupuesto está cerrado en 30.000 €", "budget_locked"],
  ["El acuerdo de confidencialidad ya está firmado", "nda"],
  ["Todo esto va bajo NDA", "nda"],
  ["We signed the NDA last week.", "nda"],
  ["Ayer firmamos el contrato con el cliente", "signed_contract"],
  ["El SOW está firmado desde el lunes", "signed_contract"],
  ["We countersigned the MSA after a small redline.", "signed_contract"],
  ["El alcance queda cerrado: nada de app de Android", "scope_frozen"],
  ["Hemos congelado el alcance hasta marzo", "scope_frozen"],
  ["Heads-up: scope is frozen until Q3.", "scope_frozen"],
  ["El cliente ha aprobado un tope de 45.000 €", "budget_locked"],
  ["El presupuesto aprobado no se toca", "budget_locked"],
  ["Budget is locked at 80k EUR for phase one.", "budget_locked"],
  ["Es un sistema sanitario y tiene que cumplir el RGPD", "compliance"],
  ["Los pagos tienen que cumplir PCI-DSS", "compliance"],
  ["Al ser administración pública aplica el ENS", "compliance"],
  ["This is a HIPAA-regulated system, audit trail mandatory.", "compliance"],
  ["La fecha límite es inamovible: el 15 de marzo", "deadline_hard"],
  ["La app tiene que salir antes del 1 de junio por la feria", "deadline_hard"],
  ["There's a hard deadline of November 15th.", "deadline_hard"],
  ["Nos comprometimos a entregar el MVP en tres meses", "explicit_commitment"],
  ["El cliente aceptó quitar las notificaciones push", "explicit_commitment"],
  ["We agreed to a 3-month MVP with the customer.", "explicit_commitment"],
];

const NOT_ANCHORED = [
  "Una app para reservar amarres en un club náutico, con login y pagos",
  "Añade también un panel de administración y exportar a Excel",
  "No hay NDA todavía",
  "Todavía no hemos firmado el NDA",
  "We haven't signed the contract yet.",
  "El presupuesto no está cerrado, dime cuánto costaría",
  "No aplica el RGPD porque no guardamos datos personales",
  "¿Cuánto costaría con un equipo más pequeño?",
  "Necesitamos una fecha límite realista para la primera fase",
  "El cliente no ha aceptado el alcance",
  "Quiero un máximo de 5 pantallas en la primera versión",
];

test("detectAnchors ancla los compromisos firmes, en español y en inglés", () => {
  for (const [text, rule] of ANCHORED) assert.ok(detectAnchors(text).includes(rule), `${text} → ${rule} (dio ${detectAnchors(text).join(", ") || "nada"})`);
});

test("detectAnchors no ancla lo que no es un compromiso ni lo que el cliente niega", () => {
  for (const text of NOT_ANCHORED) assert.deepEqual(detectAnchors(text), [], text);
});

test("SessionStore crea sesiones vacías con su propio id y las encuentra por él", () => {
  const store = new SessionStore(6);
  const [a, b] = [store.create(), store.create()];
  assert.notEqual(a.id, b.id);
  assert.equal(store.get(a.id), a);
  assert.equal(store.get("no-existe"), undefined);
  assert.deepEqual([a.metadata, a.history.turns.length, a.history.anchors.length, a.history.summary, a.history.maxTurns], [EMPTY_METADATA, 0, 0, null, 6]);
});
