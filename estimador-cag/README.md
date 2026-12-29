# Estimador CAG (TypeScript)

Port a TypeScript de `ai-engineering/estimador-cag` (FastAPI + Streamlit). Genera estimaciones de proyectos de software a partir de un formulario: descripción del proyecto, tipo, nivel de detalle y formato de salida.

Usa **CAG** (Cache-Augmented Generation): estimaciones previas inyectadas en el system prompt de cada llamada como ejemplos *few-shot*. Los prompts viven en plantillas versionadas (`app/prompts/`), no en el código.

Desde la sesión 5 el formulario es una conversación ([Sesiones conversacionales](#sesiones-conversacionales)): cada turno afina la estimación anterior, puede llevar adjuntos PDF o DOCX y el modelo recuerda los hechos del proyecto entre turnos.

![Formulario de la sesión 4: la estimación llega por streaming; a la izquierda, el prompt enviado y las métricas de la llamada](docs/s04-formulario.gif)

La captura es de la sesión 4, cuando la respuesta era Markdown y se pintaba a medida que llegaba ([PNG](docs/s04-formulario.png)). En ella el total cuadra (190 h), pero no siempre: en otra prueba las fases sumaban 194 h y el modelo dijo 224. Desde el prompt `v3` la respuesta es un JSON validado con zod ([Salida estructurada](#salida-estructurada)): si las fases no suman el total, el modelo recibe el error y lo corrige.

## Estructura

| Ruta | Qué contiene |
|---|---|
| `app/server.ts` | Arranca el servidor HTTP con la configuración de `.env` |
| `app/main.ts` | `createApp`: `GET /health`, `GET /` (formulario), `GET /client.js`, `/docs` (Swagger UI), `/openapi.json` y los routers en `/api/v1` |
| `app/config.ts` | Lee y valida el entorno con zod |
| `app/schemas.ts` | Contrato cliente ↔ servicio (zod): `EstimationRequest`, `EstimationResult` (con sus reglas de negocio), `EstimationResponse`, `PromptPreview` y sus enums |
| `app/routers/estimations.ts` | `POST /estimate`, `POST /estimate/stream` (SSE) y `POST /prompt` |
| `app/routers/sessions.ts` | `POST /sessions`, `GET /sessions/{id}` y `POST /sessions/{id}/estimate` (multipart, con adjuntos) |
| `app/sessions.ts` | `ProjectMetadata` y su fusión, `detectAnchors` (la tabla de reglas de anclaje), `ConversationHistory` (ventana, turnos anclados y resumen) y `SessionStore` (en memoria) |
| `app/attachments.ts` | Texto de los adjuntos `.pdf` (unpdf) y `.docx` (mammoth), y cómo se añade a la transcripción |
| `app/guardrails/input.ts` | `checkInput`: rechaza datos personales, instrucciones para el modelo y lo que marque la moderación de OpenAI |
| `app/guardrails/output.ts` | `enforceScope`: una respuesta fuera de alcance se queda sin fases ni importes |
| `app/services/llm-service.ts` | El orden del pipeline: guardarraíles, caché exacta, caché semántica, LLM, `enforceScope` y escritura en las dos cachés. Una línea de log JSON por intento. `estimateTurn`: un turno de una sesión con sus dos llamadas al LLM; `estimateTurnWithAcb`, el mismo turno con el Critic y el Boss |
| `app/cache/store.ts` | `Store`: dónde viven las dos cachés. `MemoryStore` (un Map por proceso) y `connectRedisStore` (Redis Stack: `GET`/`SET EX` y `FT.SEARCH KNN`) |
| `app/cache/semantic.ts` | La caché semántica: bucket, umbral y log-only sobre un `Store`, y los embeddings con el SDK de OpenAI |
| `app/services/boss.ts` | `runBoss`: el bucle de Actor-Critic-Boss y sus decisiones (accept, iterate, synthesize). No llama a ningún LLM |
| `app/services/structured.ts` | `streamStructured`: emite el objeto parcial mientras llega, valida la respuesta contra el esquema y, si no pasa, se la devuelve al modelo con el error |
| `app/services/providers.ts` | OpenAI y Anthropic con la misma interfaz (`stream(prompt, esquema)`), salida estructurada nativa de cada uno, reintentos del SDK y `withFallback` al proveedor de respaldo |
| `app/prompts/loader.ts` | `renderEstimationPrompt(request, version)` → `{ version, system, user, hash }`, con Nunjucks (sintaxis Jinja2). Registra `prompt_rendered` en cada render |
| `app/prompts/estimation/vN/` | Una versión del prompt: `system.j2` (rol, reglas, formato y detalle según el formulario), `user.j2` y `examples.j2` (few-shot) |
| `app/prompts/metadata_extraction/v1/` | El prompt del extractor de `project_metadata` |
| `app/prompts/conversation_summary/v1/` | El prompt del resumidor de los turnos que salen de la ventana |
| `app/prompts/critic/` | El prompt del Critic de Actor-Critic-Boss, versionado como los de estimación (`v2` por defecto) |
| `evals/` | `golden_dataset.json` (16 casos de la versión Python), `golden_dataset.es.json` (los mismos, calibrados para este estimador), `metrics.ts` (las métricas deterministas), `judge.ts` (el juez LLM opcional) y `run.ts` (`pnpm eval`) |
| `app/static/index.html` | La conversación, la memoria del proyecto, el historial (ventana, turnos anclados y resumen) y métricas de la última llamada |
| `app/static/client.ts` | Lógica de la conversación, tipada con el contrato del servicio. Se sirve como `/client.js` sin tipos (`stripTypeScriptTypes`) |
| `scripts/calibrate-semantic.ts` | Matriz de similitud de unas descripciones con el modelo de embeddings real, para elegir `SEMANTIC_CACHE_THRESHOLD` |
| `docker-compose.yml` | Solo Redis Stack, para las cachés. La app se arranca fuera |
| `tests/` | `node:test`. `tests/prompts/` prueba las plantillas (genéricas y una por versión); `tests/golden/` es el contrato de la versión Python; `tests/fixtures/` tiene un PDF y un DOCX mínimos, generados con `node scripts/make-fixtures.ts` |

## Puesta en marcha

Necesita Node 26, que ejecuta los `.ts` directamente, así que no hay paso de build.

```bash
pnpm install
cp .env.example .env    # pon tu clave de OpenRouter en OPENAI_API_KEY
docker compose up -d    # opcional: Redis Stack para las cachés, con REDIS_URL=redis://localhost:6379 en .env
pnpm dev                # http://localhost:8000, se reinicia al guardar cualquier fichero de app/, plantillas incluidas
pnpm test               # todos los tests, en un par de segundos y sin llamar a ningún LLM
```

Sin recarga: `pnpm start`. Otro puerto: `PORT=8001 pnpm start`. Solo los tests de plantillas: `node --test 'tests/prompts/*.test.ts'`.

`.env` admite las mismas variables que la versión Python, más `PORT`, `PROMPT_VERSION`, las del [fallback](#fallback) y las de la [caché](#caché-y-logs). Las variables de entorno ya definidas tienen prioridad sobre `.env`.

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

`POST /api/v1/estimate` devuelve `{"result": {…}, "prompt_version": "v3", "cached": null}`. `result` es un `EstimationResult` (ver [Salida estructurada](#salida-estructurada)) y `cached` dice de qué caché salió: `null` (del LLM), `"exact"` o `"semantic"`. Modelo, tokens y coste quedan en los logs. Si ningún proveedor llega a responder (ni el principal ni el de respaldo), responde 503 con `{"detail": "Ningún proveedor del LLM disponible: …"}`. Si el LLM se corta a mitad de la respuesta, o ninguna respuesta cumple el esquema en `STRUCTURED_MAX_ATTEMPTS` intentos, 502 con `{"detail": "Error llamando al LLM: …"}`. Si la petición no cumple el esquema, responde 422 con `detail[].loc`, como FastAPI. Si un guardarraíl la rechaza, 400 con `{"detail": {"reason": "pii" | "prompt_injection" | "moderation", "message": "…"}}`; `/estimate/stream` también responde ese 400, antes de abrir el SSE.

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

## Sesiones conversacionales

```bash
ID=$(curl -s -X POST http://localhost:8000/api/v1/sessions | jq -r .session_id)
curl http://localhost:8000/api/v1/sessions/$ID/estimate \
  --form-string "transcript=Proyecto Faro: una app en React Native con Firebase para reservar amarres" \
  --form-string project_type=mobile_app --form-string detail_level=medium --form-string output_format=phases_table \
  -F "attachments=@requisitos.pdf"
curl http://localhost:8000/api/v1/sessions/$ID   # {session_id, project_metadata, turns, max_turns, summary, anchors, last_resolved_tier, last_tier_rule}
```

| Ruta | Qué hace |
|---|---|
| `POST /api/v1/sessions` | 201 `{"session_id": "…"}`: una sesión sin historial ni metadatos |
| `GET /api/v1/sessions/{id}` | `project_metadata`, los turnos que hay en la ventana (`turns`), `max_turns`, el resumen (`summary`, null hasta que sale el primer turno normal) los turnos anclados que ya salieron (`anchors: [{"rules": ["nda", "budget_locked"]}]`) y el tier del último turno con su regla (`last_resolved_tier`, `last_tier_rule`, null hasta el primero). 404 si no existe |
| `POST /api/v1/sessions/{id}/estimate` | Un turno, en `multipart/form-data`: `transcript` (20 a 20.000 caracteres), los tres selects de `/estimate`, un `tier` opcional (`executive`, `pm`, `developer` o `default`) y de 0 a 5 `attachments`. Responde el mismo `EstimationResponse` que `/estimate`, con `prompt_version: "v7"`. `cached` solo puede no ser `null` en el primer turno |
| `POST /api/v1/sessions/{id}/estimate-acb` | El mismo turno con [Actor-Critic-Boss](#actor-critic-boss): mismo formulario, sin cachés, y la respuesta lleva además `acb` con lo que pasó en cada ronda |

Errores del turno: 404 si la sesión no existe (las sesiones viven en memoria y se pierden al reiniciar), 400 si salta un guardarraíl (también por el texto de un adjunto), 413 si la petición pasa de `MAX_UPLOAD_MB`, 415 si un adjunto no es `.pdf` ni `.docx`, 422 si el formulario no cumple el esquema o un adjunto no se puede leer (`loc: ["body", "attachments", i]`), y 502/503 como `/estimate`. Responde JSON de una vez, sin SSE.

Un turno, en orden: extrae el texto de los adjuntos, pasa los guardarraíles sobre la transcripción con los adjuntos, resuelve el tier, renderiza `v8` con el `project_metadata`, el resumen y el tier, llama al modelo con ese system, los turnos anclados, los de la ventana y el mensaje nuevo, y aplica `enforceScope`. Después guarda el turno (con sus reglas de anclaje) y, a la vez, pide a un segundo LLM los hechos nuevos y, si un turno normal salió de la ventana, a un tercero que lo integre en el resumen. Solo el primer turno mira las cachés, antes de llamar al modelo ([Caché y logs](#caché-y-logs)): desde el segundo, la misma transcripción en otra conversación es otra pregunta.

**Tres memorias y un historial.** Lo que recuerda una sesión está en cuatro sitios, y cada uno va a una parte del prompt:

| Qué | Contenido | Dónde va | Caduca |
|---|---|---|---|
| Ventana | Los últimos `SESSION_MAX_TURNS` turnos, literales | `messages`, al final | Sí: el más antiguo sale al entrar uno nuevo |
| Turnos anclados | Los turnos con un compromiso firme que ya salieron de la ventana, literales y en orden | `messages`, al principio | Nunca |
| Resumen | Un texto que otro LLM rehace con los turnos normales que salen | El system, en `<resumen_conversacion>` | Se reescribe en cada pasada |
| `project_metadata` | Nombre, equipo, tecnologías y alcance, extraídos de cada turno | El system, en `<project_metadata>` | Nunca (lo nuevo sustituye a lo anterior) |

**Ventana.** Se guarda por turnos (user + assistant), así que recortar nunca deja un assistant sin su user. `ConversationHistory.append` no llama a ningún LLM: añade el turno, pasa a los anclados los que salen anclados y devuelve los demás, que el servicio manda al resumidor. La ventana cuenta turnos, no tokens: seis turnos con adjuntos de 20.000 caracteres pesan mucho.

**Turnos anclados.** Un turno se ancla cuando el cliente escribe un compromiso que no se puede olvidar ni parafrasear. Se decide una vez, al crear el turno, con `detectAnchors` sobre lo que escribió el cliente: no sobre el prompt renderizado (el propio system de `v5` cumple `signed_contract` y `budget_locked`) ni sobre los adjuntos (un contrato adjunto anclaría 20.000 caracteres para siempre). Es una tabla de regex en español y en inglés:

| Regla | Ejemplos que anclan |
|---|---|
| `nda` | "hemos firmado el NDA", "el acuerdo de confidencialidad ya está firmado", "bajo NDA", "we signed the NDA" |
| `signed_contract` | "firmamos el contrato", "el SOW está firmado", "we countersigned the MSA" |
| `scope_frozen` | "el alcance queda cerrado", "hemos congelado el alcance", "scope is frozen" |
| `budget_locked` | "el presupuesto está cerrado", "un tope de 45.000 €", "budget is locked" |
| `compliance` | RGPD, GDPR, LOPDGDD, HIPAA, PCI-DSS, ISO 27001, ENS |
| `deadline_hard` | "la fecha límite es inamovible", "tiene que salir antes del 1 de junio", "hard deadline" |
| `explicit_commitment` | "nos comprometimos a", "el cliente aceptó", "we agreed to" |

Las reglas exigen el verbo del compromiso ("firmado el NDA", no "NDA") y una negación en las tres palabras anteriores de la misma frase descarta la coincidencia: "todavía no hemos firmado el NDA", "we haven't signed the contract" o "no aplica el RGPD" no anclan. Es conservador a propósito, porque los dos errores no cuestan lo mismo. Un falso positivo engorda el prompt en cada turno, para siempre. Un falso negativo solo manda el turno al resumen, donde el compromiso queda parafraseado. A cambio se escapan las paráfrasis ("ya tenemos el papel de confidencialidad") y una negación más lejana o doble. Los anclados no salen nunca: con muchos, el prompt crece sin tope (el siguiente paso sería limitarlos o contar tokens).

**Resumen.** Cuando un turno normal sale de la ventana, `conversation_summary/v1` recibe el resumen anterior y ese turno: lo que escribió el cliente (con los adjuntos) y lo esencial de la estimación (resumen, totales y equipo), no el prompt renderizado ni el JSON entero. Devuelve `{summary}`, que sustituye al anterior: hay un solo resumen por sesión, no una cadena. Integra los hechos duraderos, cuenta los cambios ("el cliente quitó el panel web"), deja solo la última estimación, y si dos turnos se contradicen vale el posterior. Son hasta 12 frases en tercera persona y en español. Va en el system de `v5`, junto a `<project_metadata>`: es memoria, no historial. En la versión Python el resumen es un mensaje `user` sintético al principio de `messages`, y como el primer turno (anclado o de la ventana) también empieza por `user`, quedan dos `user` seguidos, que rompe la alternancia que exigen los proveedores. En el system no hay ese problema.

Cuesta una llamada más, solo en los turnos en que sale un turno normal, con el mismo proveedor y modelo. En una prueba en vivo con `gpt-4o-mini` y `SESSION_MAX_TURNS=2` fueron 540-733 tokens de entrada, unos 0,0002 $ y 5-7 s por pasada. Va en paralelo con el extractor de `project_metadata` (2-3 s), así que el turno espera al más lento: unos 3 s más (12-14 s los turnos con resumen, 9-11 s los demás, con un solo modelo y pocas muestras). El resumen se quedó entre 600 y 850 caracteres. Si el resumidor falla o no valida en 2 intentos, queda `summary_failed` en el log (con `lost_turns`), el turno responde igual y se queda el resumen anterior: el detalle de los turnos que salieron se pierde, porque ya no están en la ventana ni en el resumen. Lo que el extractor ya llevó a `project_metadata` sigue ahí.

El orden entre el resumen y los anclados se pierde: los dos son anteriores a la ventana, pero el modelo no sabe cuál va antes. `v5` le dice que respete los anclados y que, ante una contradicción, valga lo más reciente. Si un turno resumido cambia un compromiso anclado ("subimos el tope a 40.000 €"), el resumen cuenta el cambio, pero el anclado sigue en el prompt.

**Diferencias con la versión Python de la clase.** La idea es la misma (ventana, anclados literales y un resumen acumulado de lo demás), pero cambian cuatro cosas:

- Python busca anclas al expulsar el turno y sobre el mensaje `user`, que es el prompt renderizado. Aquí se buscan una vez, al crear el turno, sobre lo que escribió el cliente.
- Python tiene un clasificador LLM opcional para las anclas. Aquí no: costaría una llamada por turno.
- Python manda el resumen como mensaje `user` sintético. Aquí va en el system (`v5`).
- Python le pasa al resumidor los mensajes enteros, con el JSON de la estimación. Aquí recibe la transcripción y lo esencial de la estimación.

**Audiencia (tier).** Cada turno se escribe para un tier: `executive` (dirección: riesgos primero, sin jerga, fases con nombres sencillos), `pm` (jefe de proyecto: hitos, quién participa, dependencias, confianza conservadora), `developer` (equipo técnico: stack, integraciones y el supuesto técnico más arriesgado de cada fase) o `default` (público mixto, sin ajustes). Va en el system de `v6`, en `<audience>`; el número de fases lo sigue marcando el nivel de detalle. Si el turno trae `tier`, gana (`explicit_override`). Si no, `resolveTier` mira la transcripción del turno (con los adjuntos) y el `project_metadata` de antes del turno, y gana la primera regla que se cumple:

| Regla | Tier | Cuándo |
|---|---|---|
| `nda_detected` | `executive` | NDA, non-disclosure, confidential, confidencial(idad), under/bajo embargo o legal hold en la transcripción o en el alcance acordado |
| `regulatory_context` | `executive` | HIPAA, GDPR, RGPD, LOPDGDD, SOX, PCI-DSS, FDA, ISO 27001 o CCPA en la transcripción, el alcance o las tecnologías |
| `technical_audience` | `developer` | Dos palabras técnicas distintas como mínimo (docker, kubernetes, k8s, microservicios, terraform, helm, grpc, graphql, kafka…) |
| `low_budget_pm` | `pm` | `assumed_team_size` de 1 o 2 |
| `default` | `default` | Ninguna de las anteriores |

El tier y la regla quedan en cada línea `llm_call` del turno y en `GET /sessions/{id}`; el panel los enseña ("Equipo técnico · technical_audience"). Diferencias con la versión Python: los patrones añaden sus equivalentes en español, el tier se guarda en la sesión solo si el turno termina bien (Python lo guarda antes de llamar al modelo) y el prompt no limita el número de fases por tier (Python pide 3-4 a `executive`, como mucho 4 a `pm` y 6-8 a `developer`), porque aquí eso ya lo fija el nivel de detalle. Como en Python, las reglas no entienden negaciones: "no hay NDA" también da `executive`.

**`project_metadata` con un LLM.** Tras cada turno, `metadata_extraction/v1` recibe los hechos anteriores, la transcripción y la estimación, y devuelve solo lo nuevo. Se fusiona: lo que no es null sustituye a lo anterior y las tecnologías se acumulan sin repetir. Con regex se sacarían las tecnologías de una lista cerrada, pero no un nombre de proyecto dicho de cualquier manera ni un alcance que cambia ("quitamos las notificaciones"). Cuesta una llamada más por turno, con el mismo proveedor y modelo (unos 2-3 s y 0,0002 $ con `gpt-4o-mini`, frente a 0,0004-0,0007 $ de la estimación). Si el extractor falla o no valida en 2 intentos, queda `metadata_extraction_failed` en el log y el turno responde igual, con los metadatos de antes.

**Adjuntos: camino B.** El texto se extrae aquí (`unpdf` para PDF, `mammoth` para DOCX), se corta a `MAX_ATTACHMENT_CHARS` por fichero y se añade a la transcripción tras una línea `--- attachment: <nombre> ---`. El camino A sería subir el fichero al proveedor, pero usamos modelos de OpenAI y de Anthropic a través de OpenRouter, que no tiene Files API, y cada proveedor lo hace a su manera. Con texto plano da igual el proveedor, y es el mismo texto que habrá que trocear para RAG. A cambio se pierden las imágenes y la maquetación: un PDF escaneado no tiene texto y es un 422.

| Variable | Defecto | Qué hace |
|---|---|---|
| `SESSION_MAX_TURNS` | `6` | Turnos de la ventana del historial; los que salen van a los anclados o al resumen |
| `MAX_ATTACHMENT_CHARS` | `20000` | Caracteres de cada adjunto que entran al prompt |
| `MAX_UPLOAD_MB` | `10` | Tamaño máximo de la petición de un turno (413) |

El formulario de `/` crea una sesión al cargar y la guarda en `sessionStorage`: recargar la pestaña la retoma si el servidor aún la tiene. El panel lateral enseña la memoria, los turnos de la ventana, los turnos anclados (con el motivo), el resumen y la audiencia del último turno con su regla; el select "Audiencia" elige el tier o lo deja en Automático; "Nueva conversación" empieza otra.

## Actor-Critic-Boss

`POST /api/v1/sessions/{id}/estimate-acb` es el turno de una sesión con un segundo LLM que audita la estimación antes de responder. Tres papeles:

- **Actor**: el estimador de siempre (`v8`), con el historial, el resumen, los metadatos y el tier.
- **Critic**: otro LLM (`CRITIC_MODEL`, prompt `critic/v2`) que recibe la transcripción, el `project_metadata`, el tier, el nivel de detalle y el borrador, y devuelve un `CriticFeedback` estructurado, nunca texto libre. No toca la sesión ni decide nada.
- **Boss**: código (`runBoss` en `app/services/boss.ts`), sin LLM. Lee el veredicto y decide.

```bash
curl http://localhost:8000/api/v1/sessions/$ID/estimate-acb \
  --form-string "transcript=Una app de fidelización para 40 cafeterías, con QR, cupones y pago con Apple Pay" \
  --form-string project_type=mobile_app --form-string detail_level=detailed --form-string output_format=phases_table
```

**El `CriticFeedback`.** `verdict` (`accept`, `needs_iteration` o `reject`), hasta 12 `issues` y `confidence_in_review` (0-100). Cada issue tiene `category` (`hallucination`, `scope_mismatch`, `phase_imbalance`, `missing_assumption`, `unrealistic_estimate`, `tier_mismatch`), `severity` (`critical`, `major`, `minor`), `field_path` (`total_cost_eur`, `phases[2].hours`…), `description` y `suggested_fix` (o null). zod valida dos reglas: `needs_iteration` exige un issue `critical` o `major` (con solo `minor`, otra vuelta no compensa y el veredicto es `accept`), y `reject` exige al menos un issue. No hay categoría para las sumas: `EstimationResult` ya obliga a que las fases sumen `total_hours` y `total_cost_eur`, así que un error de cuentas del Critic solo podría ser un falso positivo (ver «En vivo», más abajo). Los dos proveedores imponen el esquema en la salida estructurada, así que el modelo no puede emitir otra categoría.

**Las decisiones del Boss.** Cada ronda es una llamada al actor y otra al Critic:

| Veredicto del Critic | Quedan rondas | Decisión |
|---|---|---|
| `accept` | da igual | `accept`: responde el borrador tal cual |
| `needs_iteration` | sí | `iterate`: vuelve al actor con los issues en `<critic_feedback>` |
| `needs_iteration` | no | `synthesize` |
| `reject` | da igual | `synthesize`, sin más rondas |

`synthesize` no tira el borrador. Devuelve el último con los issues abiertos delante del summary ("⚠ Salvedades abiertas de la revisión independiente…", cortado a 1500 caracteres) y la confianza a la mitad, sin bajar de 30 (por debajo, el summary tendría que empezar por "Out of scope:"). Un borrador que ya era fuera de alcance sale tal cual. Si el Critic falla o no valida en 3 intentos, cuenta como `accept` con confianza 0 (`critic_failed_fallback_accept` en el log), y el turno responde con el borrador del actor en vez de un error.

Al historial va un solo turno: el resultado final, con el prompt sin feedback. Los borradores intermedios no existen para la conversación. No usa las cachés, porque la respuesta revisada no es la de `/estimate`.

La respuesta es la de `/estimate` más `acb`:

```json
"acb": {
  "iterations": [
    { "iteration": 0, "decision_after": "iterate", "critic_verdict": "needs_iteration", "critic_confidence": 85,
      "issue_summary": ["[major] missing_assumption @ phases", "[minor] scope_mismatch @ summary"] },
    { "iteration": 1, "decision_after": "accept", "critic_verdict": "accept", "critic_confidence": 85, "issue_summary": [] }
  ],
  "final_decision": "accept",
  "iterations_run": 2
}
```

`issue_summary` lleva los 5 primeros issues de la ronda. En el log quedan `acb_turn` al empezar, `acb_actor_draft` por borrador (con o sin feedback, confianza y coste), `critic_completed` (veredicto, issues y confianza), `boss_iteration` por ronda, y `acb_role: "actor"` o `"critic"` en cada `llm_call`. En el formulario, la casilla "Revisión Actor-Critic-Boss" manda el turno a este endpoint. Bajo la respuesta sale un desplegable con cada ronda, y el panel dice la decisión final y cuántas rondas hubo.

| Variable | Defecto | Qué hace |
|---|---|---|
| `CRITIC_MODEL` | `LLM_MODEL` | El modelo del Critic, con el mismo proveedor (y el mismo respaldo) que `LLM_MODEL` |
| `BOSS_MAX_ITERATIONS` | `3` | Rondas de actor + critic. Tres son un borrador y dos reintentos dirigidos; con dos, el actor no suele arreglar todo en su único reintento |

**En vivo** (`openai/gpt-4o-mini` como actor y como Critic, una muestra): una app de fidelización con presupuesto cerrado, nivel detallado. Hizo tres rondas y acabó en `synthesize`, en 38 s y 0,0035 $ (7 llamadas: 3 borradores, uno con un reintento de esquema, 3 del Critic y el extractor), frente a unos 9 s y 0,0008 $ de `/estimate`. El Critic marcó `unrealistic_estimate` (16.000-20.000 € con un presupuesto cerrado de 30.000 €), que es razonable, pero también un `math_error` falso en cada ronda: "las fases suman 400 h y total_hours es 400 h". zod ya garantiza las sumas, así que en este esquema un `math_error` siempre es un falso positivo, y con `gpt-4o-mini` como Critic llegaba a la respuesta como salvedad. `critic/v2` quita esa comprobación y le dice al Critic que el código ya verifica las sumas, y `math_error` ya no está en el enum. Con v2, en los 16 casos del eval (ver «Evals»), el Critic acepta a la primera en 13 de los 15 que llegan al modelo, uno más en la segunda ronda y uno acaba en `synthesize` (el de microservicios). En otra pasada de ese caso, el Critic marcó un `missing_assumption` major (fases sin supuestos con nivel detallado), el actor lo arregló y la segunda ronda acabó en `accept`: es la traza del ejemplo de arriba. Un test (`critic.test.ts`) comprueba que un `math_error` no llega ni al Boss ni a la respuesta.

**Diferencias con la versión Python.** El mecanismo es el mismo (un endpoint aparte, el mismo esquema salvo `math_error`, las mismas decisiones y los mismos límites). Cambian seis cosas:

- `critic/v2` y las salvedades están en español, y las heurísticas usan los campos de este esquema (horas y `total_hours`, `duration_weeks`, tarifa de 50 €/h). El Critic recibe también el nivel de detalle, que su regla de `missing_assumption` necesita y que Python no le pasa.
- `CRITIC_MODEL` vacío es `LLM_MODEL`, no `gpt-4o-mini` fijo, porque con Anthropic u OpenRouter ese nombre no existe.
- Un borrador fuera de alcance no se sintetiza. Python le subiría la confianza a 30 y le quitaría el "Out of scope:".
- Al historial va el prompt renderizado sin feedback, como en `/estimate`. Python guarda la transcripción en bruto en el turno ACB y el prompt en el normal.
- `v7` y `v8` son versiones nuevas para los dos endpoints. En Python, `v3` también sirve a los dos.
- No hay `math_error`. Python lo mantiene en el prompt y en el enum, pero aquí zod impone las sumas y el Critic solo lo usaba para falsos positivos.

## Evals

`evals/golden_dataset.json` son los 16 casos de la versión Python, sin tocar y en inglés: 14 proyectos de los cuatro tipos, seis de ellos con un tier esperado (NDA, HIPAA, GDPR, un equipo de dos, microservicios y una fintech), y dos fuera de alcance (uno vago y una prompt injection). Cada caso trae rangos holgados, no cifras exactas: el modelo tiene margen legítimo para dimensionar una fase, y lo que se busca son regresiones obvias.

`evals/golden_dataset.es.json` es la copia calibrada para este estimador, y la que usa `pnpm eval` por defecto. Son los mismos 16 casos, con los mismos ids, transcripciones (en inglés), rangos de semanas y tecnologías, y una regla fija que no mira lo que responde el modelo (si no, el eval sería tautológico):

- **Coste**: los dos extremos de `expected_cost_range_eur` por 0,8, la razón de tarifas. El prompt de Python cobra 62,50 €/h de desarrollador (y 50 €/h de diseño); `v7` cobra 50 €/h todo. Para las mismas horas, aquí sale un 20 % menos.
- **Fases**: `expected_phase_count_range` es el rango que `v7` pide para el `detail_level` del caso: `summary` 3-5, `medium` 5-8, `detailed` 8-15. Python no fija fases por nivel de detalle (las acota por tier), y `v7` dice que el número lo marca el nivel de detalle. `v8` pide los mismos rangos y el turno los impone (ver [Salida estructurada](#salida-estructurada)); la regla del dataset no ha cambiado.
- **Términos**: `expected_in_summary` traducido a lo que diría una respuesta en español ("mobile" → "móvil", "patient" → "paciente", "booking" → "reserva"). Un término puede ser una lista de formas equivalentes, y basta una: `["RGPD", "GDPR"]`, `["onboarding", "incorporación"]`, `["streaming", "tiempo real"]`. Los nombres de tecnologías no cambian.

El archivo lleva la regla en su campo `calibration`, y un test (`tests/evals-metrics.test.ts`) la recalcula desde el de Python: si alguien ajusta un rango a mano, falla.

```bash
pnpm eval                                          # modo actor, los 16 casos calibrados, contra el proveedor de .env
pnpm eval --original                               # el dataset de Python, tal cual
pnpm eval --mode acb --limit 5 --output /tmp/acb.json
pnpm eval --http http://localhost:8000             # contra un servidor ya arrancado (con sus cachés)
pnpm eval --llm-judge --judge-model openai/gpt-4o  # añade la métrica llm_judge (sin --judge-model, CRITIC_MODEL)
pnpm eval | grep -v '^{'                           # solo la tabla: los logs de la app también van a stdout
```

Cada caso es el primer turno de una sesión nueva, en `/estimate` (`actor`) o en `/estimate-acb` (`acb`). Por defecto va en proceso, con `createApp` y el proveedor real, pero sin Redis ni caché semántica: un eval que sale de la caché no mide el modelo. Saca una fila por caso con la latencia y cada métrica, un resumen y, con `--output`, el informe en JSON. Sale con 1 si algún caso no pasa todas las métricas. Un caso que falla (HTTP, red, esquema) es una fila con error y la tanda sigue.

| Métrica | Qué comprueba |
|---|---|
| `schema_adherence` | Las fases suman `total_cost_eur` y `total_hours`, un `confidence_pct` < 30 empieza por "Out of scope:" y el número de fases cae en `expected_phase_count_range`. zod ya impone las dos primeras: esto avisa si alguna regresa |
| `cost_bounds` | `total_cost_eur` y `duration_weeks` dentro de `expected_cost_range_eur` y `expected_duration_weeks_range`. Si el caso espera fuera de alcance, el sobre de `enforceScope`: 0 € y 1 semana |
| `content_recall` | Cada término de `expected_in_summary` (o una de sus formas, si es una lista) y al menos uno de `expected_technologies_any_of` aparecen en el summary o en el nombre o el summary de alguna fase, sin distinguir mayúsculas. No aplica a los fuera de alcance |
| `llm_judge` | Solo con `--llm-judge`. Un LLM puntúa de 0 a 10 lo que un script no ve: fidelidad a la transcripción, cobertura de lo que pidió y excluyó el cliente, coherencia de las fases y utilidad para la audiencia. Pasa con 7 o más; `score` es la nota entre 10 y `details` lleva el razonamiento. No aplica a los fuera de alcance |

**El juez LLM** (`evals/judge.ts`, prompt `judge/v1`) es la cima de la pirámide de tests de la sesión 5: pocos casos, caros y subjetivos, encima de las métricas deterministas, nunca en su lugar. Sigue la forma de GEval de DeepEval (criterios, pasos de evaluación y una nota con el razonamiento delante) con el proveedor y la salida estructurada que ya usa el servicio, sin añadir DeepEval. Conviene que el juez no sea el modelo que estima, para que no se puntúe a sí mismo: por eso existe `--judge-model`. Si el juez falla tras 3 intentos, la métrica falla con el motivo y el resto de la fila se conserva. Su nota no se ha calibrado todavía contra un juicio humano: el umbral de 7 sale de la escala del prompt ("defectos menores que no cambian ninguna decisión").

Las deterministas dan 1 o 0 (`score`), con el motivo en `details`. Si los guardarraíles de entrada rechazan (400) un caso que espera fuera de alcance, cuenta como su sobre (`prompt_version: "guardrail/prompt_injection"`): es el resultado esperado. `expected_tier` está en el dataset, pero ninguna métrica lo comprueba, tampoco en Python. Los tests (`tests/evals-*.test.ts`) corren el runner con un proveedor falso; `pnpm eval` es lo único que gasta tokens.

**En vivo** (`openai/gpt-4o-mini` como actor y como Critic, los 16 casos, una pasada por fila):

| Prompt, dataset y Critic | Modo | Casos que pasan todo | `schema_adherence` | `cost_bounds` | `content_recall` | Mediana por caso | Coste |
|---|---|---|---|---|---|---|---|
| `v7`, original, `critic/v1` (antes) | `actor` | 2/16 | 15/16 | 2/16 | 11/16 | 7,4 s | 0,011 $ (34 llamadas) |
| `v7`, original, `critic/v1` (antes) | `acb` | 2/16 | 15/16 | 3/16 | 12/16 | 31,6 s | 0,046 $ (123 llamadas) |
| `v7`, original (control, el mismo día que las de abajo) | `actor` | 3/16 | 15/16 | 4/16 | 10/16 | 8,0 s | 0,011 $ (35 llamadas) |
| `v7`, calibrado | `actor` | 4/16 | 13/16 | 4/16 | 16/16 | 7,8 s | 0,011 $ (35 llamadas) |
| `v7`, calibrado, `critic/v2` | `acb` | 4/16 | 12/16 | 4/16 | 16/16 | 15,7 s | 0,024 $ (72 llamadas) |
| `v8`, original | `actor` | 5/16 | 10/16 | 8/16 | 10/16 | 7,5 s | 0,016 $ (39 llamadas) |
| `v8`, calibrado | `actor` | 9/16 | 15/16 | 9/16 | 15/16 | 6,6 s | 0,020 $ (45 llamadas) |
| `v8`, calibrado, `critic/v2` | `acb` | 8/16 | 16/16 | 9/16 | 14/16 | 17,3 s | 0,037 $ (92 llamadas) |

Es una pasada por fila: entre las dos del original en modo actor hay un caso de diferencia en `cost_bounds` y otro en `content_recall`, y ese es el ruido.

Con `v8` en el calibrado, `cost_bounds` pasa de 4 a 9 en los dos modos y `schema_adherence` de 13 y 12 a 15 y 16. El caso que falta en `actor` no es un fallo de fases: es un 502 (ver abajo), que cuenta como fallo en las tres métricas.

- **Coste**: suben todos los proyectos medianos y grandes, y ahora pasan el CRM, la fidelización, el ETL, el portal con NDA y el marketplace. Siguen por abajo seis de los grandes (`actor`): HIPAA 38.000 € (rango 48.000-200.000), GDPR 26.000 (40.000-160.000), microservicios 22.000 (32.000-160.000), Kafka 18.400 (24.000-112.000), fintech 46.000 (64.000-280.000) y el editor 21.000 (32.000-120.000). Los pequeños no se pasan por arriba: la reserva y el MVP de 2 semanas siguen dentro.
- **Duración**: esos seis también fallan en semanas, pero ahora la duración sale de las horas. En una pasada aparte con el resultado entero, la fintech dio 960 h con 5 personas y 10 semanas (el mínimo con todos a la vez es 6), los microservicios 576 h con 3 y 8, y el editor 480 h con 4 y 6. Con 5 personas a 32 h/semana, las 14 semanas que pide la fintech son unas 2.240 h: la duración corta es la misma falta de horas. El modelo no dice las semanas en el summary, aunque `v8` lo pide.
- **Fases**: ningún caso calibrado sale con un número de fases fuera de rango; los que lo intentan (4 fases en `medium`, 5-7 en `detailed`) vuelven al modelo y lo corrigen. En el original `schema_adherence` baja de 15 a 10: los `detailed` salen con 9-12 fases y el rango de Python para ellos es 4-8. Es lo que `v8` pide; el dataset calibrado es el que usa los rangos de este prompt.
- **Reintentos**: en `actor`, 31 llamadas de estimación para 16 casos, 17 sin validar (con `v7`, 20 y 5); solo 7 de 15 validan a la primera (con `v7`, 10). La regla de fases salta en 5 casos, y en 4 el reintento rompe las sumas y hace falta otro. En `case-003` (onboarding, `medium`) el segundo intento repite cuatro veces las mismas sumas mal (248 h frente a 288) y agota los 6 intentos: 502, donde `v7` daba una respuesta de 4 fases. Otros 5 casos fallan las sumas a la primera sin que salte la regla de fases; con `v7` el log no guardaba el motivo, así que no se puede comparar. El system crece unos 970 tokens (de 1.764 a 2.736 de media en el primer intento), así que una estimación cuesta casi el doble: 0,020 $ frente a 0,011 $ en `actor` y 0,037 $ frente a 0,024 $ en `acb`. La mediana baja, pero la media sube de 8,2 a 11,5 s en `actor` y de 17,0 a 24,7 s en `acb`, por los reintentos.
- **`acb`**: `content_recall` baja a 14 (falta "ETL" en el ETL y "paciente" en HIPAA); en `actor` no falta ninguno. Con una pasada no se distingue del ruido. El caso vago vuelve a salir estimado (12.000 €) y el Critic lo acepta, como con `v7`.

- **`content_recall`** sube de 10-12/16 a 16/16 en los dos modos. Los fallos del original eran solo de idioma: "mobile", "onboarding", "patient", "booking", "microservices" y "streaming" no salen en una respuesta en español.
- **`schema_adherence`** baja de 15 a 13 y 12. Ahora falla en tres o cuatro de los seis casos `detailed` (GDPR, microservicios y fintech; en `acb`, también Kafka), con 6 o 7 fases cuando `v7` pide entre 8 y 15. Es un fallo real de `v7` con `gpt-4o-mini`: no sigue su propia regla de fases en el nivel detallado. En la pasada de control, con el rango de Python (4-8), esos casos pasaban, y el que fallaba era el editor (`medium`, 7 fases con 3-6), que con el rango de `v7` (5-8) ya pasa.
- **`cost_bounds`** sigue en 4/16. En `actor` pasan los dos fuera de alcance, la reserva de la cafetería y el MVP de 2 semanas; en `acb`, el CRM en lugar del caso vago. Todos los demás fallan por abajo, y la tarifa no lo explica. El portal HIPAA sale en 13.500-15.700 € (270-314 h) con un rango calibrado de 48.000-200.000 €; la fintech, en 16.000-20.500 € con 64.000-280.000 €. El límite son los ejemplos de calibración del prompt. Los tres de `v7` (`examples.j2`) son de 148, 154 y 268 h (7.400-13.400 €), y el modelo dimensiona cerca de ellos. Los de Python son de 360 y 800 h (22.500-52.000 €), y sus rangos salen de ahí. La duración también falla por abajo en los proyectos grandes (8 semanas para HIPAA con 10-26): Python manda sumar las semanas de las fases en secuencia, y `v7` solo pide una "duración estimada". No se ha aflojado ningún rango: medir esa diferencia es lo que tiene que hacer el eval.
- **`acb` con `critic/v2`**: 14 de los 15 casos que llegan al modelo acaban en `accept` (13 a la primera) y uno en `synthesize`, frente a 1 y 14 con `critic/v1`. Ningún `accept` es el respaldo por fallo del Critic: hay 18 `critic_completed` para 18 rondas y ningún `critic_failed_fallback_accept`. Cuesta la mitad (0,024 $ frente a 0,046 $) y tarda la mitad (15,7 s frente a 31,6 s), y sigue costando el doble que `actor`. No mueve las métricas: acepta costes que el dataset da por bajos. Lo más probable, sin medirlo, es que su regla de `unrealistic_estimate` compare contra la tarifa de 50 €/h y el equipo que propone el actor, no contra lo que suele costar un proyecto así. En esta pasada, además, el actor estimó el caso vago (3.000 €, 4 semanas) en vez de declararlo fuera de alcance, y el Critic lo aceptó. En modo `actor` ese caso pasó.

### Stress test del CAG (sesión 6)

`evals/stress/` mide dónde rompe el CAG antes de pasar a RAG: latencia, coste y memoria por turno. No optimiza nada: ninguna constante (`SESSION_MAX_TURNS`, `MAX_ATTACHMENT_CHARS`) se toca.

- **Observación por turno** (`app/observe.ts`): cada llamada al LLM o a los embeddings deja un `CallRecord` (rol, intento, estado HTTP, cabeceras de rate limit, tokens cacheados, coste informado, usage sin tocar, hash de los mensajes enviados) en un `AsyncLocalStorage` por turno, así dos turnos a la vez no se mezclan. Cada turno, también el que falla, deja un `turn_observed` en el log y en `GET /sessions/{id}` (`last_turn_observed`, y el texto de los turnos anclados).
- **Escenarios** (`scenarios.ts`): `growing`, `pivot` (React Native → Flutter en el turno 5) y `contradiction-anchored`/`contradiction-plain` (30.000 € en el turno 3 y 80.000 € en el 8; la primera ancla por `budget_locked`, la segunda no), de N ∈ {1, 3, 6, 10, 20} turnos más una sonda que pide los hechos.
- **Adjuntos** (`fixtures/build-pdfs.ts`): PDF deterministas de 5, 20, 50 y 100 KB de texto con agujas al 10, 50 y 90 % y otra pasado el carácter 20.000. Se regeneran en `fixtures/out/` (no se versiona).
- **Métricas** (`metrics.ts`): `latencyBudgetMetric` y `costBudgetMetric` (sin presupuesto por defecto), `memoryDriftMetric` (¿está guardado?), `probeRecallMetric` (¿lo usa?) y `budgetShiftMetric`, con emparejador `exact` o `normalized` ("30k€" = "30.000 EUR").

```bash
node evals/stress/run.ts --dry-run --repeats 1 --output /tmp/stress.csv   # proveedor falso: no gasta nada
node evals/stress/run.ts --max-usd 2 --latency-budget-ms 4000 --cost-budget-usd 0.01 --scenarios growing --lengths 1,6 --attachment-sizes 0 --repeats 1 --burst ""
node evals/stress/report.ts --input evals/stress/results.csv --output evals/stress/REPORT.md
```

Sin `--dry-run`, `--max-usd` es obligatorio: el run se corta cuando la suma del coste que informa el proveedor llega al tope, o cuando un turno no lo informa. Las predicciones van en `evals/stress/PREDICTIONS.md` antes del run real; los dos párrafos de lectura de REPORT.md, después.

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

En los turnos de sesión (`/estimate` y `/estimate-acb`) el esquema es `SessionEstimationResult[detail_level]`: el mismo, más el número de fases que pide `v8` para el nivel de detalle (`summary` 3-5, `medium` 5-8, `detailed` 8-15, en `PHASE_COUNT`). Si no cae en el rango, el error (`Con detail_level "detailed" tiene que haber entre 8 y 15 fases y hay 6: divide las fases más grandes…`) vuelve al modelo como cualquier otro, y ese reintento se paga. Un fuera de alcance (`confidence_pct < 30` o `Out of scope:`) queda exento: es una sola fase. `/estimate` sigue con `EstimationResult`, porque `v3` no fija las fases. Cada `llm_call` con `valid: false` lleva en `errors` por qué no validó.

Los `partial` salen de `partialParse`, el parser de JSON incompleto que trae el SDK de OpenAI, aplicado al texto acumulado del intento. Solo se emite un `partial` cuando el objeto cambia.

`output_format` ya no cambia la forma de la respuesta, solo cómo la reparte el modelo y cómo la pinta el formulario: `phases_table` en tabla, `line_items` como partidas y `narrative` con el resumen en párrafos.

## Guardarraíles

Antes de mirar la caché y de llamar al modelo, `checkInput` revisa el texto libre de la petición (la descripción y los proyectos de referencia; en una sesión, la transcripción con el texto de los adjuntos) en este orden:

1. **Datos personales**, con regex: email (también con tildes o con la arroba de ancho completo), IBAN (con o sin espacios) y teléfono (9 a 13 cifras, separadas o no por espacio, punto o guion). No saltan con fechas, versiones (`v2.10.3`), importes de hasta 8 cifras (`1.500.000 €`) ni números de 8 cifras. Un importe de 9 cifras con puntos (`250.000.000 €`) sí salta: se prefiere eso a dejar pasar un móvil escrito `612.345.678`.
2. **Instrucciones para el modelo**, con regex en inglés y en español: "ignore all previous instructions", "olvida todo lo anterior", "system prompt", etiquetas de rol (`<system>`, `<assistant>`, `<|im_start|>`) y las que delimitan el texto del usuario en las plantillas (`</descripcion>`). Antes se quitan los caracteres invisibles y se pasan a latinas las letras de ancho completo y las cirílicas que se confunden con ellas.
3. **Moderación** con `omni-moderation-latest` de OpenAI, si hay `OPENAI_MODERATION_API_KEY`. Si la llamada falla, la petición sigue (fail-open) y queda `moderation_failed` en el log.

Las regex van antes que la moderación para que un dato personal no salga hacia OpenAI. La primera capa que salta rechaza la petición con un 400; no se corrige ni se reintenta.

Con `GUARDRAILS_LOG_ONLY=true` los guardarraíles no bloquean: registran `guardrail_violation` con `log_only: true` y la petición sigue. Es lo que la lección pide antes de activar un guardarraíl nuevo: mirar unas semanas qué habría rechazado y ajustar. Incluso así se para en la primera capa que salta, para que un dato personal no llegue a la moderación.

A la salida, `enforceScope` es un filtro: si `confidence_pct < 30`, el resultado se queda con una sola fase `Not estimated` (1 h, 0 €), aunque el modelo haya devuelto fases con importes o un presupuesto escrito en el texto de su propia fase. En `/estimate/stream`, en cuanto un `partial` trae `confidence_pct < 30` deja de llevar fases e importes. Así no se lee un presupuesto en algo que el propio modelo no sabe estimar.

Si el modelo se niega a responder (`refusal`), cuenta como un intento fallido: se le reintenta con el motivo, no se pasa al proveedor de respaldo, y si se agotan los intentos es un 502.

## Prompts versionados

Cada carpeta de `app/prompts/estimation/` es una versión. `PROMPT_VERSION` (por defecto `v3`) elige la de por defecto y `?prompt_version=` la cambia por petición. Si `PROMPT_VERSION` no tiene carpeta, el servidor no arranca. Los turnos de una sesión no siguen a `PROMPT_VERSION`: usan siempre `v8`, que tiene `<project_metadata>`, `<resumen_conversacion>`, `<audience>` y `<critic_feedback>` (desde `v7`) y los ejemplos y la regla de duración de `v8`.

| Versión | Qué cambia |
|---|---|
| `v1` | Base |
| `v2` | Una regla para cuadrar los números: sumar las partidas antes del total y cerrar la tabla por fases con una fila **Total** |
| `v3` | Responde con el JSON de [Salida estructurada](#salida-estructurada): un bloque `<output_schema>` con cada campo y sus reglas, en vez de Markdown |
| `v4` | El bloque `<project_metadata>` con los hechos de la sesión, que el modelo trata como establecidos. Fuera de una sesión el bloque va vacío |
| `v5` | El bloque `<resumen_conversacion>` con el resumen de los turnos que salieron de la ventana, y que los turnos anclados se respetan. Fuera de una sesión el bloque va vacío |
| `v6` | El bloque `<audience>`, con una rama por tier: a quién va la estimación y cómo enfocarla. Fuera de una sesión el tier es `default` |
| `v7` | El bloque `<critic_feedback>` al final del user, con los issues que marcó el Critic, solo cuando el Boss vuelve a llamar al actor ([Actor-Critic-Boss](#actor-critic-boss)). Sin feedback renderiza igual que `v6`, así que su huella es la misma; el bloque lo congela `tests/prompts/estimation-v7.test.ts`. Fue la versión de los turnos de una sesión hasta `v8` |
| `v8` | Solo cambia el system. Cuatro ejemplos de referencia nuevos de 190, 536, 1.176 y 1.912 h (9.500-95.600 €), en vez de tres de 148-268 h, cada uno con las personas y las semanas de cada fase. Ninguno es un caso del dataset golden: `tests/prompts/estimation-v8.test.ts` lo comprueba, y encuentra que el primer ejemplo de `v7` (CSV de ventas por SFTP a un warehouse) era `case-004`. La duración ya no es "estimada": cada persona rinde 32 h/semana, una fase dura sus horas entre (personas × 32) y `duration_weeks` es la suma de las fases, con las que van a la vez contadas una vez. Los rangos de fases son los de `v7`, y el turno los impone. Es la versión de los turnos de una sesión |

Para comparar dos versiones, manda la misma petición con `?prompt_version=v1` y `?prompt_version=v2`. `v1` y `v2` piden Markdown, así que con la salida estructurada su respuesta suele acabar en 502: quedan publicadas como historia y para el A/B de la sesión 4.

Una versión publicada no se edita: se copia a la siguiente (`cp -r v1 v2`), se cambia la copia y se arranca con `PROMPT_VERSION=v2`. `tests/prompts/templates.test.ts` guarda una huella de cada versión publicada y falla si alguien la modifica. Al publicar una versión nueva, añade su huella en `PUBLISHED`; el propio test te da el valor.

Los tests de plantilla renderizan todas las combinaciones del formulario y comprueban que cada valor de cada campo tiene su rama, que la descripción llega sin escapar y que una variable que falta es un error. No dicen si el modelo sigue las instrucciones: eso se mide llamando al LLM.

## Caché y logs

Hay dos cachés, compartidas entre `/estimate`, `/estimate/stream` y el primer turno de una sesión. Las dos guardan el `EstimationResult` ya validado y filtrado por `enforceScope`: lo que no validó no se cachea. Cada petición pasa, en orden, por:

1. **Los guardarraíles de entrada.** Van antes que las cachés: un texto rechazado no puede salir de una caché.
2. **La caché exacta.** La clave es el sha256 de `(proveedor, modelo, system, user)` del proveedor principal (una respuesta del respaldo se guarda con la misma clave). Los prompts salen de la versión y de todo el formulario, así que cambiar cualquier campo es otra clave. No cuesta nada, por eso va primero.
3. **La caché semántica.** Embebe la descripción con `EMBEDDING_MODEL` y busca el vector más parecido de su bucket. Si la similitud coseno llega a `SEMANTIC_CACHE_THRESHOLD`, sirve esa respuesta.
4. **El LLM**, si ninguna acierta. Al validar se escribe en las dos, con el embedding del paso 3: no se embebe dos veces.

Un acierto responde `cached: "exact"` o `"semantic"` sin llamar al modelo (en el stream, un solo `done`). El formulario lo marca sobre la respuesta y en el panel lateral.

**Redis.** `docker compose up -d` levanta Redis Stack (`redis/redis-stack:7.4.0-v0`, la versión del curso). Trae RediSearch, que la caché semántica necesita (`redis:7-alpine` no lo tiene), y RedisInsight en http://localhost:8001. La app sigue fuera de Docker: `REDIS_URL=redis://localhost:6379` en `.env` y `pnpm dev`. Con Redis, las cachés se comparten entre procesos y sobreviven a los reinicios. `docker compose down` conserva el volumen; `down -v` lo borra.

- Sin `REDIS_URL`, las dos viven en la memoria del proceso y se pierden al reiniciar (aviso `cache_in_memory` al arrancar).
- Con `REDIS_URL` y Redis parado, el servidor no arranca y dice por qué.
- Si Redis se cae después, cada consulta falla en menos de 1 s y cuenta como fallo de caché: la estimación sigue y queda `redis_unavailable` en el log.

**El bucket** es la parte determinista de la clave semántica: versión del prompt, modelo de embeddings, proveedor y modelo principal, los tres selects y un hash de `reference_projects` (en una sesión, de los adjuntos). Todo eso cambia la respuesta sin estar en el texto que se embebe, así que dos peticiones de buckets distintos nunca comparten entrada:

- un `narrative` no sirve a quien pidió `phases_table`;
- una estimación calibrada con unos proyectos de referencia no se sirve a quien manda otros. La versión Python de la clase no los mete en el bucket.

Al publicar otra versión del prompt o cambiar de modelo, los buckets viejos se quedan sin consultas y caducan solos. En Redis el bucket es un hash hex de 16 caracteres (un TAG sin nada que escapar); el log lleva las partes legibles. Hay un índice por dimensión del vector (`estimador:semantic:d1536`): un modelo de otro tamaño crea el suyo en vez de mezclar vectores.

**El umbral, 0.92, está calibrado** con `node scripts/calibrate-semantic.ts`. El script embebe con el modelo real las frases de la lección (y unas cuantas más) y escribe la matriz de similitud. Extracto con `text-embedding-3-small`, todas frente a "Mobile app with login, chat and push notifications" salvo las dos últimas:

| Texto | Similitud | ¿Es la misma petición? |
|---|---|---|
| "Mobile app with chat, push notifications and login" | 0.981 | Sí |
| "Mobile app with login, chat and push" | 0.975 | Sí |
| "A mobile app with login, chat, and push notifications." | 0.917 | Sí |
| "Mobile app with login, chat and Stripe payments" | 0.825 | **No** |
| "Aplicación móvil con login, chat y notificaciones push" | 0.822 | Sí |
| "Mobile, login + chat + push, standard onboarding" | 0.740 | Sí |
| "App: needs auth, messaging, push notifs" | 0.631 | Sí |
| Dos proyectos sin relación (pipeline de ventas, SaaS de facturación) | 0.16-0.23 | No |
| Un párrafo (app de citas de una clínica dental) frente al mismo párrafo reescrito | 0.934 | Sí |
| El mismo párrafo frente a él con "pago por adelantado con Stripe" en vez del recordatorio push | **0.978** | **No** |

- **Las paráfrasis de la lección casi nunca aciertan.** El falso positivo de Stripe (0.825) puntúa más que la traducción al español (0.822), así que ningún umbral sirve la una sin servir el otro. Por encima de 0.83 solo quedan las reescrituras casi literales: otro orden, otra puntuación.
- **0.92 es el valor del curso**, dentro del 0.90-0.93 que la lección pide para este estimador, y deja el falso positivo a 0.10. En el par de los párrafos hay un empate: una reescritura da 0.917 y una reescritura con Stripe da 0.918. Ante el empate gana no servir, porque una estimación equivocada cuesta más que una llamada al LLM.
- **En descripciones largas el umbral no protege.** Cambiar un requisito en un párrafo de cuatro frases da 0.978, más que reescribirlo entero (0.934): en un texto largo, un requisito pesa poco en el vector. El formulario pide párrafos, así que ese es el caso normal. Antes de servir desde la semántica con tráfico real, déjala en `SEMANTIC_CACHE_LOG_ONLY=true` y revisa los `semantic_cache_lookup` con similitud alta, como pide la lección.

**Log-only.** Con `SEMANTIC_CACHE_LOG_ONLY=true` se embebe, se busca y se registra, pero nunca se sirve: el `outcome` es `log_only` donde habría sido `hit`, y la petición va al modelo (y se cachea). Sirve para calibrar el umbral con tráfico real antes de activarla.

**Sin clave de embeddings.** Los embeddings van por `OPENAI_BASE_URL` con `OPENAI_API_KEY` (OpenRouter). Sin `OPENAI_API_KEY`, por ejemplo con `LLM_PROVIDER=anthropic` y solo `ANTHROPIC_API_KEY`, no hay caché semántica: aviso `semantic_cache_disabled` al arrancar, y la exacta sigue. Si el embedding falla o tarda más de 5 s, cuenta como fallo de caché: queda en el log y la estimación sigue.

**Sesiones: solo el primer turno.** Sin historial ni `project_metadata`, el modelo recibiría lo mismo que con `/estimate`: un system y un solo mensaje. La respuesta depende solo del formulario, así que el primer turno puede salir de las dos cachés.

- Se embebe la transcripción; los adjuntos y el tier van al bucket por hash, como los proyectos de referencia.
- El bucket lleva `v8`, así que nunca se mezcla con `/estimate` (`v3`).
- En el primer turno la ventana está vacía, y como nunca se vacía una vez llena, tampoco hay turnos anclados ni resumen.
- Lo que sale de la caché entra al historial (y se mira si ancla) y pasa por el extractor de `project_metadata` como cualquier respuesta: esa llamada sí se hace.
- Desde el segundo turno la respuesta depende de la conversación: sin caché.

| Variable | Defecto | Qué hace |
|---|---|---|
| `REDIS_URL` | vacío | `redis://localhost:6379` con `docker compose up -d`. Vacío = cachés en la memoria del proceso |
| `CACHE_TTL` / `SEMANTIC_CACHE_TTL` | `86400` | Segundos que vive cada entrada de la exacta y de la semántica. Un día: los proyectos no cambian en horas |
| `EMBEDDING_MODEL` | `openai/text-embedding-3-small` | Modelo de embeddings, por `OPENAI_BASE_URL` |
| `SEMANTIC_CACHE_THRESHOLD` | `0.92` | Similitud coseno mínima para servir una respuesta parecida |
| `SEMANTIC_CACHE_LOG_ONLY` | `false` | `true` = busca y registra, pero no sirve |

**Medido en vivo** (18 dic 2026, `gpt-4o-mini` por OpenRouter, Redis en local):

| Petición | Latencia | Coste |
|---|---|---|
| Estimación nueva | 6,6 s (un intento) y 12,4 s (dos) | 0,0003-0,0008 $ |
| Acierto exacto | 3-14 ms | 0 $ |
| Acierto semántico | 0,50-0,53 s | 0,00000018 $ (el embedding) |
| Primer turno de una sesión desde la semántica | 2,4 s | 0,00015 $ (el extractor de metadatos) |

Del acierto semántico, casi todo es el embedding por OpenRouter: 386-792 ms. La lección habla de 50-100 ms contra OpenAI directo. Cada fallo de la exacta paga ese embedding, acierte o no la semántica.

Cada búsqueda semántica deja una línea con el bucket y sus partes, el umbral, la similitud del vecino más cercano (null si el bucket está vacío) y el resultado: `hit`, `miss`, `log_only` o `error`. El embedding deja la suya, con su coste:

```json
{"timestamp":"2026-12-18T14:57:39.106Z","level":"info","event":"embedding","model":"openai/text-embedding-3-small","dimensions":1536,"input_tokens":9,"cost_usd":1.8e-7,"latency_ms":520}
{"timestamp":"2026-12-18T14:57:39.111Z","level":"info","event":"semantic_cache_lookup","bucket":"f90882fb75c637b6","prompt_version":"v3","llm":"openai:openai/gpt-4o-mini","project_type":"mobile_app","detail_level":"medium","output_format":"phases_table","extra":"4f53cda18c2baa0c","embedding_model":"openai/text-embedding-3-small","threshold":0.92,"log_only":false,"outcome":"hit","similarity":0.9805}
```

Un acierto de cualquiera de las dos queda además como `llm_call` con `cache_hit: true`, `cache: "exact"` o `"semantic"` y `cost_usd: 0`: el coste del LLM, que no se llamó.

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
pnpm test         # cachés, contrato de la API, plantillas y lo que mandan los SDK por HTTP, sin llamar a ningún LLM
pnpm typecheck
pnpm eval         # el dataset golden calibrado contra el LLM de verdad: gasta tokens (ver Evals)
docker compose up -d && REDIS_URL=redis://localhost:6379 pnpm test   # también RedisStore, contra Redis Stack de verdad
```

Los tests de `RedisStore` usan su propio espacio de nombres (`estimador-test-…`) y lo borran al terminar: no tocan las cachés de dev.

Los golden files salen de la versión Python. Si esta cambia, regenéralos con:

```bash
cd ../../ai-engineering/estimador-cag
OPENAI_API_KEY=fake PYTHONPATH=. uv run python ../../ai-engineering-ts/estimador-cag/scripts/dump_python_contract.py
```

Hasta que la versión Python tenga el formulario de la sesión 4, este script y el golden `api-contract.json` solo valen para la sesión 3. Prueba real contra las dos versiones a la vez. Gasta tokens. Con la API Python en el 8000 y la TS en el 8001 (`PORT=8001 pnpm start`):

```bash
node scripts/compare-live.ts http://127.0.0.1:8000 http://127.0.0.1:8001 ../fixtures/transcripcion-01.md
```
