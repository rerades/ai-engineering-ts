import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, describe, test } from "node:test";

import { createClient } from "redis";

import { connectRedisStore, MemoryStore, type Store } from "../app/cache/store.ts";

const BUCKET = "aaaa";
const OTHER_BUCKET = "bbbb";

/** Lo que tiene que cumplir cualquier Store: las dos cachés solo dependen de esto. */
function storeContract(makeStore: () => Promise<Store>) {
  test("get de una clave que no está es null; set y get devuelven lo guardado", async () => {
    const store = await makeStore();
    assert.equal(await store.get("exact:nada"), null);
    await store.set("exact:una", '{"a":1}', 60);
    assert.equal(await store.get("exact:una"), '{"a":1}');
  });

  test("nearest: null con el bucket vacío; si no, el más parecido del bucket con su similitud coseno", async () => {
    const store = await makeStore();
    assert.equal(await store.nearest(BUCKET, [1, 0, 0]), null);
    await store.add(BUCKET, [1, 0, 0], "a", 60);
    await store.add(BUCKET, [0, 1, 0], "b", 60);
    await store.add(OTHER_BUCKET, [0.9, 0.1, 0], "de otro bucket", 60);

    const hit = await store.nearest(BUCKET, [0.9, 0.1, 0]);
    assert.equal(hit?.value, "a");
    // cos([0.9, 0.1, 0], [1, 0, 0]) = 0.9 / √0.82; Redis lo calcula en float32
    assert.ok(Math.abs((hit?.similarity ?? 0) - 0.9 / Math.sqrt(0.82)) < 1e-5, String(hit?.similarity));
    assert.equal((await store.nearest(BUCKET, [0, 2, 0]))?.value, "b", "la norma no importa");
  });
}

describe("MemoryStore", () => {
  storeContract(async () => new MemoryStore());

  test("lo caducado ya no se ve, ni en get ni en nearest", async (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: 0 });
    const store = new MemoryStore();
    await store.set("exact:k", "v", 10);
    await store.add(BUCKET, [1, 0], "v", 10);
    t.mock.timers.tick(9_999);
    assert.equal(await store.get("exact:k"), "v");
    t.mock.timers.tick(1);
    assert.equal(await store.get("exact:k"), null);
    assert.equal(await store.nearest(BUCKET, [1, 0]), null);
  });
});

// Contra Redis Stack de verdad: `docker compose up -d` y REDIS_URL=redis://localhost:6379 pnpm test.
const redisUrl = process.env.REDIS_URL;
describe("RedisStore", { skip: redisUrl ? false : "sin REDIS_URL" }, () => {
  // Un espacio de nombres por ejecución, para no tocar las cachés de dev; se borra al terminar.
  const namespace = `estimador-test-${randomBytes(4).toString("hex")}`;
  const stores: Awaited<ReturnType<typeof connectRedisStore>>[] = [];
  const makeStore = async () => {
    const store = await connectRedisStore(redisUrl ?? "", namespace);
    stores.push(store);
    return store;
  };
  const raw = createClient({ url: redisUrl });

  after(async () => {
    await Promise.all(stores.map((store) => store.close()));
    if (!raw.isOpen) await raw.connect();
    for await (const keys of raw.scanIterator({ MATCH: `${namespace}:*` })) if (keys.length) await raw.del(keys);
    for (const index of await raw.ft._list()) if (index.startsWith(namespace)) await raw.ft.dropIndex(index);
    await raw.close();
  });

  storeContract(makeStore);

  test("set y add dejan el TTL en Redis", async () => {
    const store = await makeStore();
    await raw.connect();
    await store.set("exact:ttl", "v", 60);
    await store.add(BUCKET, [1, 0, 0], "v", 60);
    assert.ok((await raw.ttl(`${namespace}:exact:ttl`)) > 0);
    for await (const keys of raw.scanIterator({ MATCH: `${namespace}:semantic:*` })) {
      for (const key of keys) assert.ok((await raw.ttl(key)) > 0, key);
    }
  });

  test("un vector de otra dimensión va a otro índice: no rompe la búsqueda ni se mezcla", async () => {
    const store = await makeStore();
    const bucket = "cccc"; // los tests de este bloque comparten Redis: uno propio
    await store.add(bucket, [1, 0, 0], "tres", 60);
    await store.add(bucket, [1, 0, 0, 0], "cuatro", 60);
    assert.equal((await store.nearest(bucket, [1, 0, 0]))?.value, "tres");
    assert.equal((await store.nearest(bucket, [1, 0, 0, 0]))?.value, "cuatro");
  });

  test("un bucket que no es hexadecimal se rechaza: iría sin escapar dentro de la consulta", async () => {
    const store = await makeStore();
    await assert.rejects(store.nearest("v3|web_saas", [1, 0, 0]), /bucket no hexadecimal/);
  });

  test("si Redis no está al arrancar, connectRedisStore lanza con el motivo y sin la URL", async () => {
    await assert.rejects(connectRedisStore("redis://:secreto@127.0.0.1:1"), (error: Error) => {
      assert.match(error.message, /^No se puede conectar a Redis \(REDIS_URL\): connect ECONNREFUSED/);
      assert.ok(!error.message.includes("secreto"));
      return true;
    });
  });
});
