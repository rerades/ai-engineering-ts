/**
 * Dónde viven las dos cachés: la exacta (clave → valor) y la semántica (vectores por bucket → valor).
 *
 * MemoryStore es un Map por proceso: sin REDIS_URL (dev) y en los tests. RedisStore es Redis Stack: se
 * comparte entre procesos y sobrevive a los reinicios. Son las dos implementaciones reales, por eso hay
 * interfaz. Los valores son texto: quien guarda serializa y quien lee valida.
 */

import { randomUUID } from "node:crypto";

import { createClient, ReconnectStrategyError, SCHEMA_FIELD_TYPE, SCHEMA_VECTOR_FIELD_ALGORITHM } from "redis";

import { errorMessage, log } from "../log.ts";

/** El vecino más parecido de un bucket: similitud coseno (1 = mismo vector) y lo que se guardó con él. */
export type Neighbor = { readonly similarity: number; readonly value: string };

export type Store = {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, ttlSeconds: number): Promise<void>;
  /** El vector del bucket más parecido a `vector`, o null si el bucket está vacío. */
  nearest(bucket: string, vector: readonly number[]): Promise<Neighbor | null>;
  add(bucket: string, vector: readonly number[], value: string, ttlSeconds: number): Promise<void>;
};

export function cosineSimilarity(a: readonly number[], b: readonly number[]): number {
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (const [index, x] of a.entries()) {
    const y = b[index] ?? 0;
    dot += x * y;
    normA += x * x;
    normB += y * y;
  }
  return dot / Math.sqrt(normA * normB);
}

type Expiring<T> = T & { readonly expiresAt: number };

// ponytail: lo caducado no se borra, solo deja de verse; la memoria crece hasta reiniciar y nearest recorre
// todo el bucket (O(n)). Basta para dev y tests; con volumen, REDIS_URL.
export class MemoryStore implements Store {
  readonly #values = new Map<string, Expiring<{ value: string }>>();
  readonly #buckets = new Map<string, Expiring<{ vector: readonly number[]; value: string }>[]>();

  async get(key: string): Promise<string | null> {
    const entry = this.#values.get(key);
    return entry && entry.expiresAt > Date.now() ? entry.value : null;
  }

  async set(key: string, value: string, ttlSeconds: number): Promise<void> {
    this.#values.set(key, { value, expiresAt: Date.now() + ttlSeconds * 1000 });
  }

  async nearest(bucket: string, vector: readonly number[]): Promise<Neighbor | null> {
    let best: Neighbor | null = null;
    for (const entry of this.#buckets.get(bucket) ?? []) {
      if (entry.expiresAt <= Date.now()) continue;
      const similarity = cosineSimilarity(vector, entry.vector);
      if (!best || similarity > best.similarity) best = { similarity, value: entry.value };
    }
    return best;
  }

  async add(bucket: string, vector: readonly number[], value: string, ttlSeconds: number): Promise<void> {
    const entries = this.#buckets.get(bucket) ?? [];
    this.#buckets.set(bucket, [...entries, { vector, value, expiresAt: Date.now() + ttlSeconds * 1000 }]);
  }
}

// Un Redis caído o colgado tiene que ser un fallo de caché al momento, no una petición esperando.
const REDIS_TIMEOUT_MS = 1000;

/** RediSearch lee los vectores como float32 en binario. */
const toBlob = (vector: readonly number[]) => Buffer.from(new Float32Array(vector).buffer);

/**
 * Conecta con Redis Stack. Si no llega a conectar al arrancar, lanza: REDIS_URL está puesto, así que falta
 * `docker compose up -d`, y es mejor saberlo ya que servir sin caché sin que nadie se entere. Si se cae
 * después, cada comando falla al momento (cuenta como fallo de caché) y el cliente reconecta solo.
 *
 * `namespace` va delante de cada clave y del índice: los tests usan otro para no tocar las cachés de dev.
 */
export async function connectRedisStore(url: string, namespace = "estimador"): Promise<Store & { close(): Promise<void> }> {
  let connected = false;
  let down = false;
  const client = createClient({
    url,
    disableOfflineQueue: true, // sin conexión, el comando falla en vez de esperar en cola
    commandOptions: { timeout: REDIS_TIMEOUT_MS },
    socket: {
      connectTimeout: REDIS_TIMEOUT_MS,
      // Al arrancar no se reintenta (connect() lanza); después, reintentos cada vez más espaciados, hasta 2 s.
      reconnectStrategy: (retries, cause) => (connected ? Math.min(retries * 100, 2000) : cause),
    },
  });
  // Solo el primer error de cada caída: el cliente emite uno por intento de reconexión.
  client.on("error", (error) => {
    if (connected && !down) log("warning", "redis_unavailable", { error: errorMessage(error) });
    down = true;
  });
  client.on("ready", () => {
    if (down && connected) log("info", "redis_reconnected", {});
    down = false;
  });
  try {
    await client.connect();
  } catch (error) {
    // Sin la URL en el mensaje: puede llevar la contraseña. El error de verdad va dentro del de reconnectStrategy.
    const cause = error instanceof ReconnectStrategyError ? error.socketError : error;
    throw new Error(`No se puede conectar a Redis (REDIS_URL): ${errorMessage(cause)}. ¿Falta docker compose up -d?`, { cause });
  }
  connected = true;

  // Un índice por dimensión del vector, creado la primera vez que se usa esa dimensión: un vector nunca
  // acaba en un índice de otra dimensión (RediSearch lo ignoraría sin decir nada). Cambiar EMBEDDING_MODEL
  // a uno de otro tamaño crea otro índice; las entradas del anterior caducan con su TTL.
  const indexes = new Map<number, Promise<string>>();
  async function createIndex(dims: number): Promise<string> {
    const name = `${namespace}:semantic:d${dims}`;
    try {
      await client.ft.create(
        name,
        {
          bucket: SCHEMA_FIELD_TYPE.TAG,
          embedding: {
            type: SCHEMA_FIELD_TYPE.VECTOR,
            ALGORITHM: SCHEMA_VECTOR_FIELD_ALGORITHM.FLAT,
            TYPE: "FLOAT32",
            DIM: dims,
            DISTANCE_METRIC: "COSINE",
          },
        },
        { ON: "HASH", PREFIX: `${name}:` },
      );
    } catch (error) {
      if (!/index already exists/i.test(errorMessage(error))) throw error;
    }
    return name;
  }
  const index = (dims: number) => {
    let created = indexes.get(dims);
    if (!created) {
      created = createIndex(dims);
      created.catch(() => indexes.delete(dims)); // si Redis no estaba, se intenta otra vez en la siguiente
      indexes.set(dims, created);
    }
    return created;
  };

  // El bucket va dentro de la consulta de RediSearch: solo hex, que no hay que escapar en un TAG.
  const checkBucket = (bucket: string) => {
    if (!/^[0-9a-f]+$/.test(bucket)) throw new Error(`bucket no hexadecimal: ${bucket}`);
  };

  return {
    get: (key) => client.get(`${namespace}:${key}`),

    async set(key, value, ttlSeconds) {
      await client.set(`${namespace}:${key}`, value, { expiration: { type: "EX", value: ttlSeconds } });
    },

    async nearest(bucket, vector) {
      checkBucket(bucket);
      const { documents } = await client.ft.search(await index(vector.length), `(@bucket:{${bucket}})=>[KNN 1 @embedding $vector AS distance]`, {
        PARAMS: { vector: toBlob(vector) },
        RETURN: ["distance", "value"],
        DIALECT: 2,
      });
      const [hit] = documents;
      // FT.SEARCH da la distancia coseno (0 = mismo vector, 2 = opuesto).
      return hit ? { similarity: 1 - Number(hit.value.distance), value: String(hit.value.value) } : null;
    },

    async add(bucket, vector, value, ttlSeconds) {
      checkBucket(bucket);
      const key = `${await index(vector.length)}:${randomUUID()}`;
      await client
        .multi()
        .hSet(key, { bucket, value, embedding: toBlob(vector) })
        .expire(key, ttlSeconds)
        .exec();
    },

    close: () => client.close(),
  };
}
