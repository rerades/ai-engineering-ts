import { z } from "zod";

// Una variable vacía en .env cuenta como no puesta: toma el defecto. Sin esto, z.coerce.number() leería "" como 0.
const unsetIfEmpty = <T extends z.ZodType>(schema: T) => z.preprocess((value) => (value === "" ? undefined : value), schema);
const optional = unsetIfEmpty(z.string().optional());
const seconds = unsetIfEmpty(z.coerce.number().int().positive().default(86_400));
const Provider = z.enum(["openai", "anthropic"]);

const EnvSchema = z
  .object({
    OPENAI_API_KEY: optional, // clave de OpenRouter
    OPENAI_BASE_URL: z.string().default("https://openrouter.ai/api/v1"),
    ANTHROPIC_API_KEY: optional,
    ANTHROPIC_BASE_URL: optional, // vacío = API de Anthropic; https://openrouter.ai/api = OpenRouter
    LLM_PROVIDER: Provider.default("openai"),
    LLM_MODEL: z.string().default("gpt-4o-mini"),
    // Respaldo: otro proveedor (o modelo) al que se pasa si el principal no llega a responder. Vacío = sin respaldo.
    FALLBACK_PROVIDER: unsetIfEmpty(Provider.optional()),
    FALLBACK_MODEL: optional,
    LLM_RETRIES: z.coerce.number().int().min(0).default(1), // reintentos del SDK por proveedor (5xx, 429, red, timeout)
    LLM_TIMEOUT: z.coerce.number().positive().default(30), // segundos por petición
    // Intentos para que la respuesta cumpla EstimationResult; cada fallo vuelve al modelo con el error.
    STRUCTURED_MAX_ATTEMPTS: z.coerce.number().int().min(1).default(6),
    // Clave directa de OpenAI solo para /moderations (OpenRouter no la tiene). Vacío = sin moderación.
    OPENAI_MODERATION_API_KEY: optional,
    // true = los guardarraíles de entrada registran lo que rechazarían, pero dejan pasar la petición (para calibrarlos).
    GUARDRAILS_LOG_ONLY: unsetIfEmpty(z.stringbool().default(false)),
    REDIS_URL: optional, // vacío = las cachés viven en la memoria del proceso
    CACHE_TTL: seconds, // caché exacta
    SEMANTIC_CACHE_TTL: seconds,
    // Vía OPENAI_BASE_URL con OPENAI_API_KEY (OpenRouter). Sin OPENAI_API_KEY no hay caché semántica.
    EMBEDDING_MODEL: z.string().default("openai/text-embedding-3-small"),
    // Similitud coseno mínima para servir una respuesta cacheada; calibrada con scripts/calibrate-semantic.ts.
    SEMANTIC_CACHE_THRESHOLD: unsetIfEmpty(z.coerce.number().min(0).max(1).default(0.92)),
    // true = busca y registra la similitud, pero no sirve nunca de la caché semántica (para calibrar el umbral).
    SEMANTIC_CACHE_LOG_ONLY: unsetIfEmpty(z.stringbool().default(false)),
    APP_ENV: z.string().default("development"),
    PROMPT_VERSION: z
      .string()
      .regex(/^v\d+$/, "PROMPT_VERSION debe ser v1, v2…")
      .default("v3"), // carpeta de app/prompts/estimation/
    PORT: z.coerce.number().int().default(8000),
    // Turnos (pregunta + respuesta) de una sesión que ve el modelo; los anteriores solo sobreviven en project_metadata.
    SESSION_MAX_TURNS: z.coerce.number().int().min(1).default(6),
    // Caracteres que entran al prompt de cada adjunto; el resto se corta.
    MAX_ATTACHMENT_CHARS: z.coerce.number().int().min(1).default(20_000),
    // Brazo de control del stress test: window_only esconde al modelo metadatos, resumen y anclados (se siguen
    // calculando). Solo para medir cuánto aporta la memoria; en producción, none.
    MEMORY_ABLATION: z.enum(["none", "window_only"]).default("none"),
    MAX_UPLOAD_MB: z.coerce.number().positive().default(10), // tamaño máximo de un turno con adjuntos (413)
    // Actor-Critic-Boss: el modelo del Critic, con el mismo proveedor que LLM_MODEL (vacío = LLM_MODEL), y cuántas
    // rondas actor + critic puede hacer el Boss. Tres: un borrador y dos reintentos dirigidos; con dos, el actor
    // no suele arreglar todo lo marcado en su único reintento.
    CRITIC_MODEL: optional,
    BOSS_MAX_ITERATIONS: unsetIfEmpty(z.coerce.number().int().min(1).default(3)),
  })
  .transform((env, ctx) => {
    const credentials = {
      openai: { apiKey: env.OPENAI_API_KEY, baseUrl: env.OPENAI_BASE_URL },
      anthropic: { apiKey: env.ANTHROPIC_API_KEY, baseUrl: env.ANTHROPIC_BASE_URL },
    };
    const providerSettings = (provider: ProviderName, model: string, role: "LLM_PROVIDER" | "FALLBACK_PROVIDER") => {
      const { apiKey, baseUrl } = credentials[provider];
      if (!apiKey) {
        ctx.addIssue({ code: "custom", message: `Falta ${provider.toUpperCase()}_API_KEY para ${role}=${provider}` });
        return undefined;
      }
      return { provider, model, apiKey, baseUrl };
    };

    const primary = providerSettings(env.LLM_PROVIDER, env.LLM_MODEL, "LLM_PROVIDER");
    let fallback: ProviderSettings | undefined;
    if (env.FALLBACK_PROVIDER) {
      if (env.FALLBACK_MODEL) fallback = providerSettings(env.FALLBACK_PROVIDER, env.FALLBACK_MODEL, "FALLBACK_PROVIDER");
      else ctx.addIssue({ code: "custom", message: `Falta FALLBACK_MODEL para FALLBACK_PROVIDER=${env.FALLBACK_PROVIDER}` });
    }
    if (!primary || (env.FALLBACK_PROVIDER && !fallback)) return z.NEVER;
    return {
      primary,
      fallback,
      llmRetries: env.LLM_RETRIES,
      llmTimeoutMs: env.LLM_TIMEOUT * 1000,
      structuredMaxAttempts: env.STRUCTURED_MAX_ATTEMPTS,
      moderationApiKey: env.OPENAI_MODERATION_API_KEY,
      guardrailsLogOnly: env.GUARDRAILS_LOG_ONLY,
      redisUrl: env.REDIS_URL,
      cacheTtlSeconds: env.CACHE_TTL,
      // undefined = sin caché semántica
      embeddings: env.OPENAI_API_KEY ? { model: env.EMBEDDING_MODEL, apiKey: env.OPENAI_API_KEY, baseUrl: env.OPENAI_BASE_URL } : undefined,
      semanticCache: { threshold: env.SEMANTIC_CACHE_THRESHOLD, ttlSeconds: env.SEMANTIC_CACHE_TTL, logOnly: env.SEMANTIC_CACHE_LOG_ONLY },
      appEnv: env.APP_ENV,
      promptVersion: env.PROMPT_VERSION,
      port: env.PORT,
      sessionMaxTurns: env.SESSION_MAX_TURNS,
      maxAttachmentChars: env.MAX_ATTACHMENT_CHARS,
      memoryAblation: env.MEMORY_ABLATION,
      maxUploadBytes: env.MAX_UPLOAD_MB * 1024 * 1024,
      criticModel: env.CRITIC_MODEL ?? env.LLM_MODEL,
      bossMaxIterations: env.BOSS_MAX_ITERATIONS,
    };
  });

export type ProviderName = z.infer<typeof Provider>;
/** Lo que necesita un cliente de SDK: con qué proveedor, qué modelo y con qué credenciales. */
export type ProviderSettings = { provider: ProviderName; model: string; apiKey: string; baseUrl: string | undefined };
export type Settings = z.infer<typeof EnvSchema>;

export function parseSettings(env: Record<string, string | undefined>): Settings {
  const result = EnvSchema.safeParse(env);
  if (!result.success) throw new Error(z.prettifyError(result.error));
  return result.data;
}

let settings: Settings | undefined;

export function getSettings(): Settings {
  if (!settings) {
    try {
      process.loadEnvFile(); // .env del directorio actual; las variables de entorno ya definidas mandan
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
    }
    settings = parseSettings(process.env);
  }
  return settings;
}
