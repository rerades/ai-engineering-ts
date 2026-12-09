import { z } from "zod";

const optional = z.preprocess((value) => (value === "" ? undefined : value), z.string().optional());

const EnvSchema = z
  .object({
    OPENAI_API_KEY: optional, // clave de OpenRouter
    OPENAI_BASE_URL: z.string().default("https://openrouter.ai/api/v1"),
    ANTHROPIC_API_KEY: optional,
    ANTHROPIC_BASE_URL: optional, // vacío = API de Anthropic; https://openrouter.ai/api = OpenRouter
    LLM_PROVIDER: z.enum(["openai", "anthropic"]).default("openai"),
    LLM_MODEL: z.string().default("gpt-4o-mini"),
    APP_ENV: z.string().default("development"),
    PROMPT_VERSION: z.string().regex(/^v\d+$/, "PROMPT_VERSION debe ser v1, v2…").default("v1"), // carpeta de app/prompts/estimation/
    PORT: z.coerce.number().int().default(8000),
  })
  .transform((env, ctx) => {
    const credentials = {
      openai: { apiKey: env.OPENAI_API_KEY, baseUrl: env.OPENAI_BASE_URL },
      anthropic: { apiKey: env.ANTHROPIC_API_KEY, baseUrl: env.ANTHROPIC_BASE_URL },
    }[env.LLM_PROVIDER];
    const { apiKey, baseUrl } = credentials;
    if (!apiKey) {
      ctx.addIssue({
        code: "custom",
        message: `Falta ${env.LLM_PROVIDER.toUpperCase()}_API_KEY para LLM_PROVIDER=${env.LLM_PROVIDER}`,
      });
      return z.NEVER;
    }
    return {
      llmProvider: env.LLM_PROVIDER,
      llmModel: env.LLM_MODEL,
      apiKey,
      baseUrl,
      appEnv: env.APP_ENV,
      promptVersion: env.PROMPT_VERSION,
      port: env.PORT,
    };
  });

export type Settings = z.infer<typeof EnvSchema>;
export type ProviderName = Settings["llmProvider"];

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
