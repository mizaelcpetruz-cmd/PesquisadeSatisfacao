import { z } from "zod";

/**
 * Validates that a cryptographic secret has at least 32 characters, sufficient Shannon entropy
 * (>= 3.2 bits/char, >= 10 distinct characters), and no predictable placeholder patterns.
 */
export function isHighEntropySecret(secret: string | undefined | null): boolean {
  if (!secret || secret.length < 32) return false;

  const lower = secret.toLowerCase();
  const weakPatterns = [
    "change-me",
    "changeme",
    "default",
    "placeholder",
    "secret-key",
    "12345678",
    "abcdefgh",
    "qwertyui",
    "dev-cron-secret",
    "dev-zenvia-secret",
    "dev-survey-secret",
    "dev-fallback",
  ];
  if (weakPatterns.some((p) => lower.includes(p))) return false;

  const freq = new Map<string, number>();
  for (const ch of secret) {
    freq.set(ch, (freq.get(ch) ?? 0) + 1);
  }
  if (freq.size < 10) return false;

  let entropy = 0;
  const len = secret.length;
  for (const count of freq.values()) {
    const p = count / len;
    entropy -= p * Math.log2(p);
  }

  return entropy >= 3.2;
}

/**
 * Server Environment Variables Schema.
 * Validates and strictly types all server-side environment variables at runtime.
 */
const ServerEnvSchema = z
  .object({
    // Node Environment
    NODE_ENV: z.enum(["development", "production", "test"]).default("development"),
    PORT: z
      .union([z.string(), z.number()])
      .optional()
      .transform((v) => (v ? Number(v) : 8080)),
    DISABLE_ALERTS: z
      .string()
      .optional()
      .transform((val) => val === "true" || val === "1"),

    // Application Base URL (Required in production, must be https)
    APP_URL: z.string().url("APP_URL deve ser uma URL válida").optional(),

    // Supabase Configuration
    SUPABASE_URL: z.string().url("SUPABASE_URL deve ser uma URL válida"),
    SUPABASE_SERVICE_ROLE_KEY: z.string().min(1, "SUPABASE_SERVICE_ROLE_KEY é obrigatória"),
    SUPABASE_PUBLISHABLE_KEY: z.string().optional(),

    // Cryptographic Secrets
    CRON_SECRET: z.string().optional(),
    ZENVIA_WEBHOOK_SECRET: z.string().optional(),
    SURVEY_TOKEN_SECRET: z.string().optional(),

    // Email / SMTP Configuration
    SMTP_HOST: z.string().min(1, "SMTP_HOST não configurado"),
    SMTP_PORT: z
      .union([z.string(), z.number()])
      .transform((v) => Number(v) || 587)
      .pipe(z.number().int().min(1).max(65535)),
    SMTP_USER: z.string().min(1, "SMTP_USER não configurado"),
    SMTP_PASS: z.string().min(1, "SMTP_PASS não configurado"),
    SMTP_FROM: z.string().min(1, "SMTP_FROM não configurado"),

    // SAP Business One Service Layer
    SAP_SL_URL: z.string().url("SAP_SL_URL deve ser uma URL válida").optional().or(z.literal("")),
    SAP_SL_COMPANY_DB: z.string().optional().default(""),
    SAP_SL_USERNAME: z.string().optional().default(""),
    SAP_SL_PASSWORD: z.string().optional().default(""),

    // Zenvia WhatsApp API
    ZENVIA_API_TOKEN: z.string().optional().default(""),
    ZENVIA_FROM: z.string().optional().default(""),
    TRUST_PROXY: z.string().optional(),
  })
  .superRefine((data, ctx) => {
    // Strict production validation rules (Items 4, 8, 17, 19)
    if (data.NODE_ENV === "production") {
      if (!data.APP_URL) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "APP_URL é obrigatória em ambiente de produção.",
          path: ["APP_URL"],
        });
      } else if (!data.APP_URL.startsWith("https://")) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "APP_URL deve obrigatoriamente utilizar o protocolo HTTPS em produção.",
          path: ["APP_URL"],
        });
      }

      if (!isHighEntropySecret(data.CRON_SECRET)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message:
            "CRON_SECRET é obrigatório em produção e deve ter no mínimo 32 caracteres aleatórios com alta entropia.",
          path: ["CRON_SECRET"],
        });
      }

      if (!isHighEntropySecret(data.ZENVIA_WEBHOOK_SECRET)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message:
            "ZENVIA_WEBHOOK_SECRET é obrigatório em produção e deve ter no mínimo 32 caracteres aleatórios com alta entropia.",
          path: ["ZENVIA_WEBHOOK_SECRET"],
        });
      }

      if (!isHighEntropySecret(data.SURVEY_TOKEN_SECRET)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message:
            "SURVEY_TOKEN_SECRET é obrigatório em produção e deve ter no mínimo 32 caracteres aleatórios com alta entropia.",
          path: ["SURVEY_TOKEN_SECRET"],
        });
      }
    }
  });

export type ServerEnv = z.infer<typeof ServerEnvSchema>;

/**
 * Returns the validated canonical base URL for external links (https://nps.petruz.com).
 * Enforces HTTPS in production and never trusts unvalidated x-forwarded-proto/host headers.
 */
export function getSafeBaseUrl(_request?: Request | null): string {
  if (process.env.APP_URL) {
    const raw = process.env.APP_URL.trim().replace(/\/+$/, "");
    let parsed: URL;
    try {
      parsed = new URL(raw);
    } catch {
      throw new Error("Configuração inválida: APP_URL não é uma URL válida.");
    }

    if (process.env.NODE_ENV === "production" && parsed.protocol !== "https:") {
      throw new Error("Configuração insegura: APP_URL deve obrigatoriamente usar HTTPS em produção.");
    }

    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      throw new Error("Configuração insegura: protocolo inválido em APP_URL.");
    }

    return `${parsed.protocol}//${parsed.host}`;
  }

  if (process.env.NODE_ENV === "production") {
    throw new Error(
      "Configuração obrigatória ausente: APP_URL deve ser definido em produção (https://nps.petruz.com).",
    );
  }

  return "https://nps.petruz.com";
}

export function getServerEnv(): ServerEnv {
  const result = ServerEnvSchema.safeParse(process.env);
  if (result.success) {
    return result.data;
  }

  if (process.env.NODE_ENV === "production") {
    console.error("[CRITICAL] Falha na validação de variáveis de ambiente do servidor:", result.error.format());
    throw new Error(`Falha nas variáveis de ambiente do servidor: ${result.error.issues.map((e: { message: string }) => e.message).join(", ")}`);
  }

  // Non-production lenient fallback
  return ServerEnvSchema.parse({
    NODE_ENV: process.env.NODE_ENV || "development",
    PORT: process.env.PORT || 4046,
    DISABLE_ALERTS: process.env.DISABLE_ALERTS,
    APP_URL: process.env.APP_URL || "https://nps.petruz.com",
    SUPABASE_URL: process.env.SUPABASE_URL || "https://placeholder.supabase.co",
    SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY || "placeholder",
    SUPABASE_PUBLISHABLE_KEY: process.env.SUPABASE_PUBLISHABLE_KEY,
    CRON_SECRET: process.env.CRON_SECRET,
    ZENVIA_WEBHOOK_SECRET: process.env.ZENVIA_WEBHOOK_SECRET,
    SURVEY_TOKEN_SECRET: process.env.SURVEY_TOKEN_SECRET,
    SMTP_HOST: process.env.SMTP_HOST || "email-ssl.com.br",
    SMTP_PORT: process.env.SMTP_PORT || 465,
    SMTP_USER: process.env.SMTP_USER || "",
    SMTP_PASS: process.env.SMTP_PASS || "",
    SMTP_FROM: process.env.SMTP_FROM || "pesquisa@petruz.com",
    SAP_SL_URL: process.env.SAP_SL_URL || "",
    SAP_SL_COMPANY_DB: process.env.SAP_SL_COMPANY_DB || "",
    SAP_SL_USERNAME: process.env.SAP_SL_USERNAME || "",
    SAP_SL_PASSWORD: process.env.SAP_SL_PASSWORD || "",
    ZENVIA_API_TOKEN: process.env.ZENVIA_API_TOKEN || "",
    ZENVIA_FROM: process.env.ZENVIA_FROM || "",
    TRUST_PROXY: process.env.TRUST_PROXY,
  }) as ServerEnv;
}
