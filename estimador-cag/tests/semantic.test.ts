import assert from "node:assert/strict";
import { test } from "node:test";

import { createSemanticCache, type Embed } from "../app/cache/semantic.ts";
import { MemoryStore, type Store } from "../app/cache/store.ts";

const PARTS = {
  prompt_version: "v3",
  llm: "openai:gpt-4o-mini",
  project_type: "mobile_app",
  detail_level: "medium",
  output_format: "phases_table",
  context: "x",
};

/** Un vector cuya similitud coseno con BASE es exactamente `similarity`. */
const at = (similarity: number) => [similarity, Math.sqrt(1 - similarity ** 2)];
const BASE = at(1);

/** Embebe con la tabla y cuenta las llamadas; un texto que no está en la tabla hace fallar al modelo. */
function fakeEmbed(table: Record<string, number[]>) {
  const calls: string[] = [];
  const embed: Embed = async (text) => {
    calls.push(text);
    const vector = table[text];
    if (!vector) throw new Error("el modelo de embeddings no responde");
    return vector;
  };
  return { embed, calls };
}

const TABLE = { base: BASE, "0.95": at(0.95), "0.85": at(0.85), "0.92": at(0.92) };

function makeCache({ store = new MemoryStore() as Store, embed = fakeEmbed(TABLE).embed, embeddingModel = "emb-a", logOnly = false } = {}) {
  return createSemanticCache({ store, embed, embeddingModel, threshold: 0.92, ttlSeconds: 60, logOnly });
}

/** Guarda "respuesta" con el texto `base` y devuelve la caché y su Store. */
async function seeded(options: Parameters<typeof makeCache>[0] = {}) {
  const store = options.store ?? new MemoryStore();
  const cache = makeCache({ ...options, store });
  const first = await cache.lookup("base", PARTS);
  assert.equal(first.hit, null, "el bucket empieza vacío");
  await first.save("respuesta");
  return { cache, store };
}

test("acierto si la similitud llega al umbral; por debajo, fallo", async () => {
  const { cache } = await seeded();
  assert.equal((await cache.lookup("0.95", PARTS)).hit, "respuesta");
  assert.equal((await cache.lookup("0.92", PARTS)).hit, "respuesta", "el umbral incluido");
  assert.equal((await cache.lookup("0.85", PARTS)).hit, null);
});

test("con logOnly busca y registra el acierto, pero nunca lo sirve", async (t) => {
  const { store } = await seeded();
  const cache = makeCache({ store, logOnly: true });
  const lines: string[] = [];
  t.mock.method(process.stdout, "write", (line: string) => lines.push(line) > 0);
  const lookup = await cache.lookup("base", PARTS);
  t.mock.restoreAll();
  assert.equal(lookup.hit, null);
  const [logged] = lines.map((line) => JSON.parse(line)).filter(({ event }) => event === "semantic_cache_lookup");
  assert.deepEqual([logged.outcome, logged.similarity, logged.threshold], ["log_only", 1, 0.92]);
});

test("cada búsqueda deja una línea con la similitud, el umbral, el resultado y las partes legibles del bucket", async (t) => {
  const { cache } = await seeded();
  const lines: string[] = [];
  t.mock.method(process.stdout, "write", (line: string) => lines.push(line) > 0);
  await cache.lookup("0.95", PARTS);
  await cache.lookup("0.85", PARTS);
  t.mock.restoreAll();
  const logged = lines.map((line) => JSON.parse(line)).filter(({ event }) => event === "semantic_cache_lookup");
  assert.deepEqual(
    logged.map(({ outcome, similarity, threshold }) => ({ outcome, similarity, threshold })),
    [
      { outcome: "hit", similarity: 0.95, threshold: 0.92 },
      { outcome: "miss", similarity: 0.85, threshold: 0.92 },
    ],
  );
  assert.equal(logged[0].project_type, "mobile_app");
  assert.equal(logged[0].embedding_model, "emb-a");
  assert.match(logged[0].bucket, /^[0-9a-f]{16}$/);
});

test("otro bucket no comparte entradas: cada parte cuenta, también el modelo de embeddings", async () => {
  const { cache, store } = await seeded();
  for (const [key, value] of Object.entries(PARTS)) {
    assert.equal((await cache.lookup("base", { ...PARTS, [key]: `${value}-otro` })).hit, null, key);
  }
  // Los vectores de otro modelo no se comparan con los de este, aunque midan lo mismo.
  assert.equal((await makeCache({ store, embeddingModel: "emb-b" }).lookup("base", PARTS)).hit, null);
  assert.equal((await cache.lookup("base", PARTS)).hit, "respuesta", "el mismo bucket sigue acertando");
});

test("el embedding se calcula una vez por petición: la escritura reutiliza el de la búsqueda", async () => {
  const { embed, calls } = fakeEmbed(TABLE);
  const lookup = await makeCache({ embed }).lookup("base", PARTS);
  await lookup.save("respuesta");
  assert.deepEqual(calls, ["base"]);
});

test("si el embedding falla es un fallo de caché, y no se guarda nada", async () => {
  const store = new MemoryStore();
  const lookup = await makeCache({ store }).lookup("texto sin embedding", PARTS);
  assert.equal(lookup.hit, null);
  await lookup.save("respuesta");
  assert.equal((await makeCache({ store }).lookup("base", PARTS)).hit, null, "save no escribió nada");
});

test("si el Store falla al buscar o al guardar es un fallo de caché, no un error", async () => {
  const broken: Store = {
    get: async () => null,
    set: async () => {},
    nearest: async () => {
      throw new Error("redis caído");
    },
    add: async () => {
      throw new Error("redis caído");
    },
  };
  const lookup = await makeCache({ store: broken }).lookup("base", PARTS);
  assert.equal(lookup.hit, null);
  await lookup.save("respuesta"); // no lanza
});
