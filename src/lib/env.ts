import { z } from "zod";

/**
 * Server-side environment variable schema.
 * Read lazily via getEnv() so Next.js build does not crash before runtime secrets
 * are supplied. Never import this file into client components.
 */
const PLACEHOLDER_AUTH_SECRET =
  "replace-with-a-random-secret-at-least-32-characters-long";

const envSchema = z.object({
  MONGODB_URI: z
    .string()
    .trim()
    .min(1, "MONGODB_URI is required.")
    .refine(
      (value) =>
        value.startsWith("mongodb://") || value.startsWith("mongodb+srv://"),
      "MONGODB_URI must start with mongodb:// or mongodb+srv://."
    ),
  MONGODB_DB_NAME: z.string().trim().min(1).default("twiggy_genie"),
  AUTH_SECRET: z
    .string()
    .refine(
      (value) => value.trim().length >= 32,
      "AUTH_SECRET must contain at least 32 non-whitespace characters."
    )
    .refine(
      (value) => value.trim() !== PLACEHOLDER_AUTH_SECRET,
      "AUTH_SECRET must be replaced with a real random secret."
    ),
  /** Optional JWT expiry duration (e.g. "24h", "7d"). Defaults to "24h". */
  AUTH_TOKEN_EXPIRY: z
    .string()
    .trim()
    .regex(/^\d+[smhd]$/, "AUTH_TOKEN_EXPIRY must look like 30m, 24h, or 7d.")
    .default("24h"),
});

export type ServerEnv = z.infer<typeof envSchema>;

/**
 * Validates and returns server environment variables from an input map
 * (defaults to process.env). Accepts an explicit source for easy unit testing.
 */
export function parseEnv(
  source: Record<string, string | undefined> = process.env
): ServerEnv {
  const result = envSchema.safeParse({
    MONGODB_URI: source.MONGODB_URI,
    MONGODB_DB_NAME: source.MONGODB_DB_NAME || undefined,
    AUTH_SECRET: source.AUTH_SECRET,
    AUTH_TOKEN_EXPIRY: source.AUTH_TOKEN_EXPIRY || undefined,
  });

  if (!result.success) {
    const details = result.error.issues
      .map((issue) => `${issue.path.join(".") || "env"}: ${issue.message}`)
      .join("; ");
    throw new Error(`Invalid server environment configuration: ${details}`);
  }

  return result.data;
}

/** Reads and validates process.env lazily on the server. */
export function getEnv(): ServerEnv {
  return parseEnv(process.env);
}

const geminiEnvSchema = z.object({
  GEMINI_API_KEY: z
    .string()
    .trim()
    .min(1, "GEMINI_API_KEY is required for AI chat.")
    .refine(
      (value) => value !== "your-gemini-api-key-here",
      "GEMINI_API_KEY must be replaced with a real API key."
    ),
  GEMINI_MODEL: z.string().trim().min(1).default("gemini-3.5-flash-lite"),
});

export type GeminiEnv = z.infer<typeof geminiEnvSchema>;

/** Validates only GEMINI_API_KEY + GEMINI_MODEL (used by Gemini agent & /api/chat). */
export function getGeminiEnv(
  source: Record<string, string | undefined> = process.env
): GeminiEnv {
  const result = geminiEnvSchema.safeParse({
    GEMINI_API_KEY: source.GEMINI_API_KEY,
    GEMINI_MODEL: source.GEMINI_MODEL || undefined,
  });

  if (!result.success) {
    const details = result.error.issues
      .map((issue) => `${issue.path.join(".") || "env"}: ${issue.message}`)
      .join("; ");
    throw new Error(`Invalid Gemini configuration: ${details}`);
  }

  return result.data;
}

/** Validates only MONGODB_URI + MONGODB_DB_NAME (used by seed/health checks). */
export function getMongoEnv(
  source: Record<string, string | undefined> = process.env
): Pick<ServerEnv, "MONGODB_URI" | "MONGODB_DB_NAME"> {
  const mongoSchema = envSchema.pick({
    MONGODB_URI: true,
    MONGODB_DB_NAME: true,
  });
  const result = mongoSchema.safeParse({
    MONGODB_URI: source.MONGODB_URI,
    MONGODB_DB_NAME: source.MONGODB_DB_NAME || undefined,
  });

  if (!result.success) {
    const details = result.error.issues
      .map((issue) => `${issue.path.join(".") || "env"}: ${issue.message}`)
      .join("; ");
    throw new Error(`Invalid MongoDB configuration: ${details}`);
  }

  return result.data;
}
