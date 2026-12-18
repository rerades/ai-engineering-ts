# Diseño: sesión 4 del máster en el port TS (salida estructurada, guardarraíles, caché semántica) + fallback de la sesión 3

Referencia de clase: `upstream/session_4_live` (`estimator/app/…`) en `~/_DEV/ai-engineering`. Notas: `master-ai`, rama `content-session-4`, `sesiones/04-productos-ia-avanzados.md`.

## Hechos comprobados (17 dic 2026)

| Pregunta | Respuesta | Cómo se comprobó |
|---|---|---|
| ¿OpenRouter tiene `/moderations`? | No: 404 con clave válida | Llamada real |
| ¿OpenRouter da embeddings `openai/text-embedding-3-small`? | Sí, 1536 dimensiones | Llamada real |
| ¿El endpoint Anthropic de OpenRouter acepta `output_config.format`? | Sí, `claude-haiku-5-5` devuelve JSON del esquema | Llamada real |
| ¿El endpoint OpenAI de OpenRouter acepta `response_format` json_schema con Claude? | Sí | Llamada real |
| ¿Salida estructurada de Anthropic con streaming y thinking? | Sí. No admite `minLength`/`minimum`/`maxItems`… | Skill claude-api |
| ¿Hay helpers zod en los SDK instalados? | `zodResponseFormat` (openai 7.71, admite zod v4) y `zodOutputFormat` (@anthropic-ai/sdk 1.17, quita lo que la API no admite) | `node_modules` |
| ¿Hay parser de JSON parcial? | `openai/_vendor/partial-json-parser/parser.mjs` (`partialParse`), exportado. No emite números a medias | Prueba local |
| ¿El curso tiene fallback en la ruta estructurada? | No: `complete_structured` se salta el Router de LiteLLM | Código de `session_4_live` |
| ¿El curso tiene streaming en la sesión 4? | No: quita `/estimate/stream` | Código de `session_4_live` |

## Dos formas posibles

**A. Espejo de Python.** `EstimationService.estimate()` y `.stream()` repiten el pipeline. `LLMWrapper.completeStructured()` esconde los reintentos, como Instructor. `Provider` conserva `complete` y `stream`.
- Hay dos caminos para la misma tarea: el problema que ya tiene hoy `llm-service.ts`, con `generateEstimation` y `streamEstimation` casi iguales.
- El stream no puede contar los reintentos (van dentro del wrapper).
- Un guardarraíl que salta dentro del generador llega cuando el SSE ya respondió 200, así que no puede devolver un 400.

**B. Un solo camino, en streaming** ← elegida.
- `Provider` solo tiene `stream`. `/estimate` consume el mismo stream y devuelve el `done`.
- Los reintentos de validación son eventos del stream, no un detalle oculto.
- El estimador separa lo que se decide **antes** de abrir el SSE (guardarraíles y cachés, que pueden dar 400) de lo que se **emite** después (parciales, reintentos y resultado).
- Cada pieza tiene un solo dueño:
  - el fallback, el proveedor;
  - la validación y los reintentos, `structured.ts`;
  - el orden del pipeline, `estimator.ts`;
  - los códigos HTTP, el router.

## Módulos y firmas

```
app/
  schemas.ts               EstimationRequest (igual), Phase, EstimationResult (+2 refine), EstimationResponse
  config.ts                + primario/respaldo, reintentos, Redis, embeddings, moderación
  services/providers.ts    Provider solo con stream(prompt, format); withFallback()
  services/structured.ts   streamStructured(): partial → retry → result, reintentos con el error de validación
  services/estimator.ts    sustituye a llm-service.ts: el orden del pipeline
  guardrails/input.ts      checkInput()  (regex de datos personales → regex de injection → moderación)
  guardrails/output.ts     enforceScope()
  cache/store.ts           Store: MemoryStore (dev y tests) y RedisStore
  cache/semantic.ts        bucket, umbral, log_only (lógica pura sobre Store + embed)
docker-compose.yml         redis/redis-stack:7.4.0-v0 (versión fijada, la del curso)
```

```ts
// providers.ts
type ChatPrompt = { system: string; messages: { role: "user" | "assistant"; content: string }[] };
type Provider = {
  readonly label: string; // "openai:openai/gpt-4o-mini", para el log
  stream(prompt: ChatPrompt, format: z.ZodType): AsyncGenerator<StreamItem>; // texto JSON a trozos + done(Completion)
};
// OpenAI: response_format = zodResponseFormat(format, "estimation"). Anthropic: output_config.format = zodOutputFormat(format).
// Reintento de transporte: maxRetries = LLM_RETRIES y timeout = LLM_TIMEOUT en el cliente del SDK (sin bucle propio).
function withFallback(primary: Provider, fallback?: Provider): Provider;
// Cambia al respaldo si el primario falla ANTES del primer trozo. Si fallan los dos: ProvidersUnavailableError (503).
// ponytail: un corte a mitad de stream no cambia de proveedor (502); hacerlo exigiría descartar los parciales ya emitidos.

// structured.ts
type StructuredEvent<T> =
  | { kind: "partial"; value: unknown }                                 // partialParse del texto acumulado del intento
  | { kind: "retry"; attempt: number; maxAttempts: number; errors: string[] }
  | { kind: "result"; value: T; completion: Completion; attempts: number };
function streamStructured<T>(provider: Provider, prompt: ChatPrompt, schema: z.ZodType<T>, maxAttempts = 6): AsyncGenerator<StructuredEvent<T>>;
// Fallo de un intento (JSON inválido, refine, refusal o max_tokens): añade assistant(texto) + user(errores) y repite.
// Al agotar los intentos: StructuredOutputError (502).

// estimator.ts
type EstimationEvent =
  | { kind: "partial"; value: unknown }
  | { kind: "retry"; attempt: number; maxAttempts: number; errors: string[] }
  | { kind: "done"; response: EstimationResponse };
type Estimator = {
  renderPrompt(request, version?): RenderedPrompt;                               // /prompt, igual que hoy
  start(request, version?): Promise<AsyncGenerator<EstimationEvent>>;
  // La parte awaited: guardarraíl de entrada → caché exacta → embedding → caché semántica. Lanza InputGuardrailViolation (400).
  // El generador: (acierto → un solo done) | streamStructured → enforceScope → escribe las dos cachés → done.
};

// guardrails/input.ts
class InputGuardrailViolation extends Error { reason: "pii" | "prompt_injection" | "moderation" }
function checkInput(description: string, moderate?: (text: string) => Promise<string[]>): Promise<void>;
// Las regex van primero, para que los datos personales nunca salgan hacia la moderación.
// moderate = OpenAI omni-moderation con OPENAI_MODERATION_API_KEY. Si no hay clave, no se modera (se avisa al arrancar).
// Si la llamada falla, la petición sigue (fail-open) y queda en el log.

// cache/store.ts
type Store = {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, ttlSeconds: number): Promise<void>;
  nearest(bucket: string, vector: number[]): Promise<{ similarity: number; value: string } | null>;
  add(bucket: string, vector: number[], value: string, ttlSeconds: number): Promise<void>;
};
// MemoryStore: Map + coseno lineal (se usa en dev sin REDIS_URL y en los tests).
// RedisStore: GET/SET EX + FT.CREATE (HASH, TAG bucket, VECTOR FLAT FLOAT32 1536 COSINE) / FT.SEARCH KNN 1.
// Dos implementaciones reales, por eso hay interfaz.

// cache/semantic.ts
bucket = `${promptVersion}|${embeddingModel}|${project_type}|${detail_level}|${output_format}`;
// El modelo de embeddings va en el bucket: si se cambia, no hay acierto (lo dijo Julián). Separador "|": ":" hay que escaparlo en TAG.
// Acierto si similarity ≥ SEMANTIC_CACHE_THRESHOLD. Con LOG_ONLY se registra y no se sirve.
// El embedding se calcula una sola vez por petición y se reutiliza al guardar (Python embebe dos veces).
```

## Contrato

```ts
Phase = { name: string; hours: int ≥ 1; cost_eur: int ≥ 0; summary: string }
EstimationResult = {
  summary: string; confidence_pct: int 0..100;
  phases: Phase[] (1..15);                    // las fases van antes que los totales (generación autoregresiva)
  total_hours: int; total_cost_eur: int; duration_weeks: int; team: string;
}
// refine 1: Σ hours = total_hours y Σ cost_eur = total_cost_eur
// refine 2: confidence_pct < 30 ⇒ summary empieza por "Out of scope:"
EstimationResponse = { result: EstimationResult; prompt_version: string; cached: null | "exact" | "semantic" }
```

Se separa de Python a propósito:
- **Horas en vez de `duration_weeks` por fase.** El dominio del port ya trabaja en horas: tarifa de 50 €/h y `reference_projects.hours`, y el fallo que medimos es que no suma bien las horas.
- **`cached` con el tipo de caché.** La interfaz tiene que distinguir la caché exacta de la semántica.

| Ruta | Error | Código | Cuerpo |
|---|---|---|---|
| ambas | Esquema de la petición | 422 | `{detail: [{type, loc, msg}]}` (como ahora) |
| ambas | Guardarraíl de entrada | 400 | `{detail: {reason, message}}` (como FastAPI con `HTTPException(detail=dict)`) |
| `/estimate` | Validación agotada | 502 | `{detail: "…"}` |
| `/estimate` | Primario y respaldo caídos | 503 | `{detail: "…"}` |
| `/estimate/stream` | 502 y 503 a mitad | 200 SSE | evento `error` `{status, detail}` |

**Eventos SSE de `/estimate/stream`:**
- `partial`: el objeto parcial del intento en curso.
- `retry`: `{attempt, max_attempts, errors}`. El cliente borra lo parcial y muestra "Reintento 2/6: …".
- `done`: un `EstimationResponse`. En un acierto de caché es el único evento.
- `error`: `{status, detail}`.

## Prompt v3

- Es una copia de v2 a la que se le quita "responde en Markdown" y se le añade `<output_schema>`, con las mismas reglas que Python: el algoritmo de las sumas y el "Out of scope:" con una fase "Not estimated".
- `output_format` sigue teniendo rama:
  - `phases_table` → fases grandes;
  - `line_items` → una fase por partida;
  - `narrative` → el `summary` como propuesta en prosa.
- La interfaz pinta cada formato a partir de los mismos datos. Así sigue en pie el test de "cada valor tiene su rama".
- v1 y v2 no se tocan: siguen sirviendo para `/prompt`, aunque `/estimate` pasa a exigir salida estructurada.
- `PROMPT_VERSION` por defecto pasa a `v3`, y el test de huellas lo congela.

## Configuración nueva (`.env.example`)

| Variable | Defecto | Notas |
|---|---|---|
| `FALLBACK_PROVIDER` / `FALLBACK_MODEL` | vacío | Vacío = sin respaldo (un `.env` solo con la clave de OpenRouter tiene que seguir arrancando). Recomendado: `anthropic` / `claude-haiku-5-5` por OpenRouter: `ANTHROPIC_API_KEY` = clave de OpenRouter y `ANTHROPIC_BASE_URL=https://openrouter.ai/api` |
| `LLM_RETRIES` / `LLM_TIMEOUT` | `1` / `30` (s) | `maxRetries` y `timeout` del SDK |
| `STRUCTURED_MAX_ATTEMPTS` | `6` | Intentos de validación |
| `REDIS_URL` | vacío | Vacío = `MemoryStore` (cachés por proceso) |
| `CACHE_TTL` / `SEMANTIC_CACHE_TTL` | `86400` | |
| `EMBEDDING_MODEL` | `openai/text-embedding-3-small` | Vía `OPENAI_BASE_URL` y `OPENAI_API_KEY` (OpenRouter). Sin clave no hay caché semántica |
| `SEMANTIC_CACHE_THRESHOLD` / `SEMANTIC_CACHE_LOG_ONLY` | `0.92` / `false` | 0.85 inicial; 0.92 tras calibrar con `scripts/calibrate-semantic.ts` (ver README) |
| `GUARDRAILS_LOG_ONLY` | `false` | Los guardarraíles de entrada registran y no bloquean (lección 05: "logging primero, bloqueo después"). Añadido tras `/pstack:interrogate` |
| `OPENAI_MODERATION_API_KEY` | vacío | Clave directa de OpenAI. Vacío = sin moderación |

Dependencia nueva: solo `redis` (node-redis, cliente oficial). Hay que revisarla antes de instalarla (`supermatt:dependency-vetting`) y fijar la versión exacta.

## Contrato golden

**No se regenera.**
- `tests/golden/api-contract.json` sale de la app Python de la sesión 2 (`estimador-cag`, campo `transcription`). `session_4_live` es otra app (`estimator/`, con Redis e Instructor), y volcar su contrato exigiría otro script y levantar su entorno.
- Se conservan `health` e `invalid` (422 con `loc`), que siguen igual.
- `llm_failure` se sustituye por la tabla de errores de arriba, probada en `tests/api.test.ts`.

## Interfaz

- **Resultado:**
  - el `summary`;
  - la confianza como barra con su %; por debajo de 30, un aviso "Out of scope";
  - las fases según `output_format` (tabla, lista numerada o párrafos);
  - una fila de totales con horas, € y semanas;
  - el equipo.
- Los parciales se pintan a medida que llegan: las fases aparecen de una en una.
- **Barra lateral:** versión del prompt, primer `partial`, tiempo total, intentos y una etiqueta de caché (exacta o semántica).
- Se quitan `marked` y `DOMPurify`: ya no hay Markdown que pintar, todo va con `textContent`.

## Unidades (en orden; cada una deja la app funcionando y se hace con `/tdd`)

1. **Fallback.**
   - Paso 0: quitar `Provider.complete`; `/estimate` consume el stream.
   - `withFallback`, `maxRetries` y `timeout` en los SDK, `ProvidersUnavailableError` → 503 (y `error` en el SSE). Configuración del primario y el respaldo.
   - *Se verifica:* el servidor HTTP local de `providers.test.ts` responde 500 al primario → el SDK hace 2 peticiones → el respaldo responde. Si los dos dan 500 → 503. Un fallo a mitad de stream no cambia de proveedor.
2. **Salida estructurada.**
   - `Phase`, `EstimationResult` con los dos refine, `ChatPrompt`, `format` en cada proveedor, `streamStructured` con reintentos, prompt v3, el nuevo `EstimationResponse`, 502 al agotar. La caché exacta pasa a guardar `EstimationResult`. La interfaz pinta el resultado final.
   - *Se verifica:* tests de los refine (las sumas no cuadran, confianza baja sin prefijo); un proveedor falso que responde mal → bien produce un evento `retry` y el segundo intento recibe el error; con 6 fallos → 502; los cuerpos HTTP capturados llevan `response_format` y `output_config.format`; huella de v3.
   - *En vivo:* `scripts/compare-live.ts` contra gpt-4o-mini y Haiku 5.5 por OpenRouter. El esquema estricto de OpenAI lleva `maximum: 9007199254740991` por `int()`: si OpenRouter lo rechaza, se acota con `.max()`.
3. **Streaming parcial.**
   - `partial` con `partialParse` en cada trozo, eventos SSE, pintado progresivo y aviso de reintento en el cliente.
   - *Se verifica:* la secuencia SSE en `api.test.ts` (`partial`… `retry` `partial`… `done`); el parser con JSON cortado; tsc sobre `client.ts`.
4. **Guardarraíles.**
   - `checkInput`: datos personales → injection → moderación (fail-open). `enforceScope`. 400 en las dos rutas, antes de abrir el SSE.
   - *Se verifica:* una tabla de casos, incluidos los que **no** deben saltar: fechas, "v2.10.3", "50.000 €", un teléfono con 8 dígitos. La moderación falsa nunca recibe un texto con email (orden). Si `moderate` lanza, la petición sigue. Una violación no llega a las cachés ni al proveedor.
5. **Redis y caché semántica.**
   - `docker-compose.yml`, `Store` (memoria y Redis), la caché exacta en `Store`, `semantic.ts` y `embed` vía OpenRouter.
   - *Se verifica:* semántica con vectores falsos (por encima y por debajo del umbral, `LOG_ONLY`, aislamiento por bucket, cambio de modelo de embeddings); si falla el embedding, cuenta como fallo de caché. El test de `RedisStore` solo corre con `REDIS_URL` (`docker compose up -d`), contra Redis Stack de verdad.
6. **Pipeline, interfaz y documentación.**
   - Un test de extremo a extremo del orden: guardarraíl → exacta → semántica → LLM → `enforceScope` → escritura. Solo se cachea lo validado. Un acierto semántico no llama al proveedor.
   - Etiqueta de caché en la interfaz, README, logbook, `.env.example` y el script en vivo.
   - Después, `/pstack:interrogate` sobre el diff.

## Fuera de alcance (añadir si hace falta)

- Fallback a mitad de stream.
- Validar que cada fase cumple `cost = hours × 50`.
- Sustituir los datos personales en vez de rechazarlos (lo que Julián monta en empresas).
- El flag `valid` en lugar del refine de confianza.
- Throttle de los `partial` (hoy se reparsea todo el texto en cada trozo: O(n²) sobre ~3 KB).
