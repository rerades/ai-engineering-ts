# Estimador CAG (TypeScript)

Port a TypeScript de `ai-engineering/estimador-cag` (FastAPI + Streamlit). Genera estimaciones de proyectos de software a partir de un formulario: descripción del proyecto, tipo, nivel de detalle y formato de salida.

Usa **CAG** (Cache-Augmented Generation): estimaciones previas inyectadas en el system prompt de cada llamada como ejemplos *few-shot*. Los prompts viven en plantillas versionadas (`app/prompts/`), no en el código.

![Formulario de la sesión 4: la estimación llega por streaming; a la izquierda, el prompt enviado y las métricas de la llamada](docs/s04-formulario.gif)

La captura es de la sesión 4, cuando la respuesta era Markdown y se pintaba a medida que llegaba ([PNG](docs/s04-formulario.png)). En ella el total cuadra (190 h), pero no siempre: en otra prueba las fases sumaban 194 h y el modelo dijo 224. Desde el prompt `v3` la respuesta es un JSON validado con zod ([Salida estructurada](#salida-estructurada)): si las fases no suman el total, el modelo recibe el error y lo corrige.

## Estructura

| Ruta | Qué contiene |
|---|---|
| `app/server.ts` | Arranca el servidor HTTP con la configuración de `.env` |
| `app/main.ts` | `createApp`: `GET /health`, `GET /` (formulario), `GET /client.js`, `/docs` (Swagger UI), `/openapi.json` y el router en `/api/v1` |
| `app/config.ts` | Lee y valida el entorno con zod |
| `app/schemas.ts` | Contrato cliente ↔ servicio (zod): `EstimationRequest`, `EstimationResult` (con sus reglas de negocio), `EstimationResponse`, `PromptPreview` y sus enums |
| `app/routers/estimations.ts` | `POST /estimate`, `POST /estimate/stream` (SSE) y `POST /prompt` |
| `app/guardrails/input.ts` | `checkInput`: rechaza datos personales, instrucciones para el modelo y lo que marque la moderación de OpenAI |
| `app/guardrails/output.ts` | `enforceScope`: una respuesta fuera de alcance se queda sin fases ni importes |
| `app/services/llm-service.ts` | Renderiza el prompt de la versión configurada, caché exact-match del resultado validado y una línea de log JSON por intento |
| `app/services/structured.ts` | `streamStructured`: emite el objeto parcial mientras llega, valida la respuesta contra el esquema y, si no pasa, se la devuelve al modelo con el error |
| `app/services/providers.ts` | OpenAI y Anthropic con la misma interfaz (`stream(prompt, esquema)`), salida estructurada nativa de cada uno, reintentos del SDK y `withFallback` al proveedor de respaldo |
| `app/prompts/loader.ts` | `renderEstimationPrompt(request, version)` → `{ version, system, user, hash }`, con Nunjucks (sintaxis Jinja2). Registra `prompt_rendered` en cada render |
| `app/prompts/estimation/vN/` | Una versión del prompt: `system.j2` (rol, reglas, formato y detalle según el formulario), `user.j2` y `examples.j2` (few-shot) |
| `app/static/index.html` | Formulario, resultado, prompt enviado y métricas de la última llamada |
| `app/static/client.ts` | Lógica del formulario, tipada con `app/schemas.ts`. Se sirve como `/client.js` sin tipos (`stripTypeScriptTypes`) |
| `tests/` | `node:test`. `tests/prompts/` prueba las plantillas (genéricas y una por versión); `tests/golden/` es el contrato de la versión Python |

## Puesta en marcha

Necesita Node 26, que ejecuta los `.ts` directamente, así que no hay paso de build.

```bash
pnpm install
cp .env.example .env    # pon tu clave de OpenRouter en OPENAI_API_KEY
pnpm dev                # http://localhost:8000, se reinicia al guardar cualquier fichero de app/, plantillas incluidas
pnpm test               # todos los tests, en menos de un segundo y sin llamar a ningún LLM
```

Sin recarga: `pnpm start`. Otro puerto: `PORT=8001 pnpm start`. Solo los tests de plantillas: `node --test 'tests/prompts/*.test.ts'`.

`.env` admite las mismas variables que la versión Python, más `PORT`, `PROMPT_VERSION` y las del [fallback](#fallback). Las variables de entorno ya definidas tienen prioridad sobre `.env`.

| Proveedor | `.env` |
|---|---|
| OpenAI vía OpenRouter (por defecto) | `LLM_PROVIDER=openai`, `LLM_MODEL=openai/gpt-4o-mini`, `OPENAI_API_KEY=<clave de OpenRouter>` |
| Anthropic directo | `LLM_PROVIDER=anthropic`, `LLM_MODEL=claude-haiku-5-5`, `ANTHROPIC_API_KEY=sk-ant-...` |
| Anthropic vía OpenRouter | Igual que el anterior, pero con `ANTHROPIC_API_KEY=<clave de OpenRouter>` y `ANTHROPIC_BASE_URL=https://openrouter.ai/api` |

### Fallback

Si el proveedor principal no llega a responder, se pasa al de respaldo, como el Router de LiteLLM de la versión Python:

| Variable | Defecto | Qué hace |
|---|---|---|
| `FALLBACK_PROVIDER` / `FALLBACK_MODEL` | vacío | Proveedor y modelo de respaldo. Vacío = sin respaldo. Usa la clave y la URL de su proveedor (`ANTHROPIC_*` u `OPENAI_*`) |
| `LLM_RETRIES` | `1` | Reintentos del SDK por proveedor (5xx, 429, red y timeout) antes de pasar al siguiente |
| `LLM_TIMEOUT` | `30` | Segundos por petición |
| `STRUCTURED_MAX_ATTEMPTS` | `6` | Intentos para que la respuesta cumpla el esquema ([Salida estructurada](#salida-estructurada)) |
| `OPENAI_MODERATION_API_KEY` | vacío | Clave directa de OpenAI para la moderación ([Guardarraíles](#guardarraíles)). Vacío = sin moderación |
| `GUARDRAILS_LOG_ONLY` | `false` | `true` = los guardarraíles de entrada registran lo que rechazarían y dejan pasar la petición |

Con solo la clave de OpenRouter: `FALLBACK_PROVIDER=anthropic`, `FALLBACK_MODEL=claude-haiku-5-5`, `ANTHROPIC_API_KEY=<clave de OpenRouter>` y `ANTHROPIC_BASE_URL=https://openrouter.ai/api`.

Solo se cambia de proveedor si el principal falla **antes del primer fragmento**. Si se corta a mitad, el cliente ya ha recibido texto y mezclar dos respuestas no tiene arreglo: es un 502. Cada fallo de un proveedor deja un `llm_provider_failed` en el log.

## API

```bash
curl -X POST http://localhost:8000/api/v1/estimate \
  -H "Content-Type: application/json" \
  -d '{"description": "El cliente necesita una landing page con formulario de contacto", "project_type": "web_saas", "detail_level": "medium", "output_format": "line_items"}'
```

| Campo | Valores |
|---|---|
| `description` | 20 a 2000 caracteres |
| `project_type` | `mobile_app`, `web_saas`, `internal_tool`, `data_pipeline` |
| `detail_level` | `summary`, `medium`, `detailed` |
| `output_format` | `phases_table`, `line_items`, `narrative` |
| `reference_projects` | Opcional (o `null`), hasta 5 `{ name, summary, hours }`: proyectos parecidos ya hechos, para calibrar las horas |

`POST /api/v1/estimate` devuelve `{"result": {…}, "prompt_version": "v3", "cached": null}`. `result` es un `EstimationResult` (ver [Salida estructurada](#salida-estructurada)) y `cached` dice de qué caché salió: `null` (del LLM) o `"exact"`. Modelo, tokens y coste quedan en los logs. Si ningún proveedor llega a responder (ni el principal ni el de respaldo), responde 503 con `{"detail": "Ningún proveedor del LLM disponible: …"}`. Si el LLM se corta a mitad de la respuesta, o ninguna respuesta cumple el esquema en `STRUCTURED_MAX_ATTEMPTS` intentos, 502 con `{"detail": "Error llamando al LLM: …"}`. Si la petición no cumple el esquema, responde 422 con `detail[].loc`, como FastAPI. Si un guardarraíl la rechaza, 400 con `{"detail": {"reason": "pii" | "prompt_injection" | "moderation", "message": "…"}}`; `/estimate/stream` también responde ese 400, antes de abrir el SSE.

`POST /api/v1/estimate/stream` recibe el mismo cuerpo y responde con Server-Sent Events:

| Evento | `data` |
|---|---|
| `partial` | El `EstimationResult` a medias del intento en curso, sin validar: los campos van apareciendo y las fases, de una en una. Un string puede llegar cortado; un número, no (llega entero o no llega) |
| `retry` | `{"attempt": 1, "max_attempts": 6, "errors": ["…"]}`: el intento no cumplió el esquema y se repite. Lo parcial anterior ya no vale |
| `done` | El mismo JSON que `/estimate`. Es el último evento; en un hit de caché, el único |
| `error` | `{"status": 503 \| 502, "detail": "…"}`, si el LLM falla: `status` es el código que habría dado `/estimate` |

Las tres rutas aceptan `?prompt_version=v2` para elegir la versión del prompt. Sin la query se usa `PROMPT_VERSION`, y una versión que no existe es un 422 con `loc: ["query", "prompt_version"]`.

`POST /api/v1/prompt` recibe el mismo cuerpo y devuelve `{ prompt_version, system, user }`: el prompt que recibiría el modelo, sin llamarlo.

Swagger UI está en `/docs`.

## Salida estructurada

La respuesta del modelo es un JSON con este esquema (`EstimationResult` en `app/schemas.ts`):

| Campo | Qué es |
|---|---|
| `summary` | Resumen y supuestos. Empieza por `Out of scope:` si no es un proyecto estimable |
| `confidence_pct` | 0–100 |
| `phases` | 1–15 `{ name, hours, cost_eur, summary }` |
| `total_hours` / `total_cost_eur` | Tienen que ser la suma exacta de las fases |
| `duration_weeks` | 1–104 |
| `team` | Equipo recomendado |

Cada proveedor recibe el esquema con su formato nativo: `response_format` (`zodResponseFormat`, json_schema estricto) en OpenAI y `output_config.format` (`zodOutputFormat`) en Anthropic. Eso garantiza la forma. Las reglas que cruzan campos (las sumas, y que `confidence_pct < 30` implique `Out of scope:`) solo las comprueba zod. Si la respuesta no las cumple, o no es JSON, se le devuelve al modelo con los errores y lo vuelve a intentar, hasta `STRUCTURED_MAX_ATTEMPTS` (por defecto 6). Al agotarlos, 502.

Los `partial` salen de `partialParse`, el parser de JSON incompleto que trae el SDK de OpenAI, aplicado al texto acumulado del intento. Solo se emite un `partial` cuando el objeto cambia.

`output_format` ya no cambia la forma de la respuesta, solo cómo la reparte el modelo y cómo la pinta el formulario: `phases_table` en tabla, `line_items` como partidas y `narrative` con el resumen en párrafos.

## Guardarraíles

Antes de mirar la caché y de llamar al modelo, `checkInput` revisa el texto libre de la petición (la descripción y los proyectos de referencia) en este orden:

1. **Datos personales**, con regex: email (también con tildes o con la arroba de ancho completo), IBAN (con o sin espacios) y teléfono (9 a 13 cifras, separadas o no por espacio, punto o guion). No saltan con fechas, versiones (`v2.10.3`), importes de hasta 8 cifras (`1.500.000 €`) ni números de 8 cifras. Un importe de 9 cifras con puntos (`250.000.000 €`) sí salta: se prefiere eso a dejar pasar un móvil escrito `612.345.678`.
2. **Instrucciones para el modelo**, con regex en inglés y en español: "ignore all previous instructions", "olvida todo lo anterior", "system prompt", etiquetas de rol (`<system>`, `<assistant>`, `<|im_start|>`) y las que delimitan el texto del usuario en las plantillas (`</descripcion>`). Antes se quitan los caracteres invisibles y se pasan a latinas las letras de ancho completo y las cirílicas que se confunden con ellas.
3. **Moderación** con `omni-moderation-latest` de OpenAI, si hay `OPENAI_MODERATION_API_KEY`. Si la llamada falla, la petición sigue (fail-open) y queda `moderation_failed` en el log.

Las regex van antes que la moderación para que un dato personal no salga hacia OpenAI. La primera capa que salta rechaza la petición con un 400; no se corrige ni se reintenta.

Con `GUARDRAILS_LOG_ONLY=true` los guardarraíles no bloquean: registran `guardrail_violation` con `log_only: true` y la petición sigue. Es lo que la lección pide antes de activar un guardarraíl nuevo: mirar unas semanas qué habría rechazado y ajustar. Incluso así se para en la primera capa que salta, para que un dato personal no llegue a la moderación.

A la salida, `enforceScope` es un filtro: si `confidence_pct < 30`, el resultado se queda con una sola fase `Not estimated` (1 h, 0 €), aunque el modelo haya devuelto fases con importes o un presupuesto escrito en el texto de su propia fase. En `/estimate/stream`, en cuanto un `partial` trae `confidence_pct < 30` deja de llevar fases e importes. Así no se lee un presupuesto en algo que el propio modelo no sabe estimar.

Si el modelo se niega a responder (`refusal`), cuenta como un intento fallido: se le reintenta con el motivo, no se pasa al proveedor de respaldo, y si se agotan los intentos es un 502.

## Prompts versionados

Cada carpeta de `app/prompts/estimation/` es una versión. `PROMPT_VERSION` (por defecto `v3`) elige la de por defecto y `?prompt_version=` la cambia por petición. Si `PROMPT_VERSION` no tiene carpeta, el servidor no arranca.

| Versión | Qué cambia |
|---|---|
| `v1` | Base |
| `v2` | Una regla para cuadrar los números: sumar las partidas antes del total y cerrar la tabla por fases con una fila **Total** |
| `v3` | Responde con el JSON de [Salida estructurada](#salida-estructurada): un bloque `<output_schema>` con cada campo y sus reglas, en vez de Markdown |

Para comparar dos versiones, manda la misma petición con `?prompt_version=v1` y `?prompt_version=v2`. `v1` y `v2` piden Markdown, así que con la salida estructurada su respuesta suele acabar en 502: quedan publicadas como historia y para el A/B de la sesión 4.

Una versión publicada no se edita: se copia a la siguiente (`cp -r v1 v2`), se cambia la copia y se arranca con `PROMPT_VERSION=v2`. `tests/prompts/templates.test.ts` guarda una huella de cada versión publicada y falla si alguien la modifica. Al publicar una versión nueva, añade su huella en `PUBLISHED`; el propio test te da el valor.

Los tests de plantilla renderizan todas las combinaciones del formulario y comprueban que cada valor de cada campo tiene su rama, que la descripción llega sin escapar y que una variable que falta es un error. No dicen si el modelo sigue las instrucciones: eso se mide llamando al LLM.

## Caché y logs

Una caché exact-match en memoria por `(proveedor, modelo, system, user)` del proveedor principal (una respuesta del respaldo se guarda con la misma clave), compartida entre `/estimate` y `/estimate/stream`. Guarda el `EstimationResult` ya validado: lo que no validó no se cachea. Los dos prompts salen de la versión y de los campos del formulario, así que cambiar cualquiera es otra clave. Un hit responde con `cached: "exact"` y se ve en el log como `cache_hit: true` y `cost_usd: 0`. Se vacía al reiniciar.

Cada intento de llamada al LLM escribe una línea JSON en stdout, con su número (`attempt`) y si validó (`valid`): los intentos fallidos también se pagan.

```json
{"timestamp":"2026-12-17T12:52:10.118Z","level":"info","event":"llm_call","prompt_version":"v3","prompt_hash":"fff9e5e6a9f48f98","attempt":1,"valid":true,"provider":"openai","model":"openai/gpt-4o-mini","input_tokens":1383,"output_tokens":399,"cost_usd":0.00044685,"latency_ms":7492,"cache_hit":false}
```

`provider` y `model` son los del proveedor que respondió, que con fallback puede ser el de respaldo. Si la llamada falla, el evento es `llm_call_failed`, con `error` y `latency_ms`.

Cada render de plantilla escribe además un `prompt_rendered` con `prompt_version` y `prompt_hash`, los 16 primeros caracteres del sha256 de system + user. El mismo `prompt_hash` aparece en `llm_call`, así que en producción se puede saber qué prompt exacto produjo cada respuesta:

```json
{"timestamp":"2026-12-09T13:08:25.705Z","level":"info","event":"prompt_rendered","prompt_version":"v1","prompt_hash":"e3e41fd8fd79e774","system_chars":3733,"user_chars":252}
```

## Comprobaciones

```bash
pnpm test         # caché, contrato de la API, plantillas y lo que mandan los SDK por HTTP, sin llamar a ningún LLM
pnpm typecheck
```

Los golden files salen de la versión Python. Si esta cambia, regenéralos con:

```bash
cd ../../ai-engineering/estimador-cag
OPENAI_API_KEY=fake PYTHONPATH=. uv run python ../../ai-engineering-ts/estimador-cag/scripts/dump_python_contract.py
```

Hasta que la versión Python tenga el formulario de la sesión 4, este script y el golden `api-contract.json` solo valen para la sesión 3. Prueba real contra las dos versiones a la vez. Gasta tokens. Con la API Python en el 8000 y la TS en el 8001 (`PORT=8001 pnpm start`):

```bash
node scripts/compare-live.ts http://127.0.0.1:8000 http://127.0.0.1:8001 ../fixtures/transcripcion-01.md
```
