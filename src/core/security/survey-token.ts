import crypto from "crypto";
import { isHighEntropySecret } from "@/core/config/env.server";

let ephemeralDevSecret: string | null = null;

/**
 * Returns the secret key used for HMAC signing of survey tokens.
 * In production, strictly requires SURVEY_TOKEN_SECRET (min 32 chars, high entropy).
 * In development, generates a random ephemeral per-process secret if none is provided.
 */
function getSurveySigningSecret(): string {
  const secret = process.env.SURVEY_TOKEN_SECRET;

  if (process.env.NODE_ENV === "production") {
    if (!isHighEntropySecret(secret)) {
      throw new Error(
        "CRITICAL SECURITY CONFIGURATION ERROR: SURVEY_TOKEN_SECRET deve ser configurado no ambiente de produção com no mínimo 32 caracteres aleatórios de alta entropia.",
      );
    }
    return secret!;
  }

  if (secret && secret.length >= 32) {
    return secret;
  }

  if (!ephemeralDevSecret) {
    ephemeralDevSecret = crypto.randomBytes(32).toString("hex");
  }
  return ephemeralDevSecret;
}

/**
 * Generates an HMAC-SHA256 signed capability token with an expiration timestamp.
 * Format: `<expiresAtUnixTimestamp>.<hmacSignature>`
 * Default expiration: 30 days.
 */
export function generateSurveyToken(surveyId: string, ttlSeconds: number = 30 * 24 * 3600): string {
  if (!surveyId) return "";
  const expiresAt = Math.floor(Date.now() / 1000) + ttlSeconds;
  const payload = `${surveyId}:${expiresAt}`;
  const signature = crypto
    .createHmac("sha256", getSurveySigningSecret())
    .update(payload)
    .digest("hex")
    .slice(0, 32);

  return `${expiresAt}.${signature}`;
}

/**
 * Verifies if a provided token is valid, matches the survey UUID, and has not expired.
 * Uses timingSafeEqual to prevent timing attacks.
 */
export function verifySurveyToken(surveyId: string, token: string | null | undefined): boolean {
  if (!surveyId || !token) return false;

  const parts = token.split(".");
  if (parts.length !== 2) return false;

  const [expStr, providedSig] = parts;
  const expiresAt = parseInt(expStr, 10);
  if (isNaN(expiresAt)) return false;

  // Check expiration
  const currentTimestamp = Math.floor(Date.now() / 1000);
  if (currentTimestamp > expiresAt) {
    return false; // Token expired
  }

  const payload = `${surveyId}:${expiresAt}`;
  let expectedSig: string;
  try {
    expectedSig = crypto
      .createHmac("sha256", getSurveySigningSecret())
      .update(payload)
      .digest("hex")
      .slice(0, 32);
  } catch {
    return false;
  }

  if (providedSig.length !== expectedSig.length) return false;

  try {
    const a = Buffer.from(providedSig);
    const b = Buffer.from(expectedSig);
    return crypto.timingSafeEqual(a, b);
  } catch {
    return false;
  }
}

/**
 * Escapes HTML characters to prevent Persistent and Reflected XSS.
 */
export function escapeHtml(unsafe: unknown): string {
  if (unsafe == null) return "";
  return String(unsafe)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}
