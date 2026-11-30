/**
 * Bounded Rate Limiter with Cardinality Control & Sanitized IP extraction.
 */

interface RateLimitEntry {
  count: number;
  resetAt: number;
}

const MAX_BUCKET_ENTRIES = 5000;
const ipBuckets = new Map<string, RateLimitEntry>();
const ALERT_COOLDOWN_MS = 5 * 60 * 1000;
let lastOperationalAlertAt = 0;

function emitRateLimitOperationalAlert(reason: string, details?: string) {
  const now = Date.now();
  if (now - lastOperationalAlertAt < ALERT_COOLDOWN_MS) {
    return;
  }
  lastOperationalAlertAt = now;

  console.error(
    `[ALERTA OPERACIONAL][RateLimiter] Falha no armazenamento compartilhado de rate limit (${reason}). Modo fail-safe restritivo ativado.${details ? ` Detalhes: ${details}` : ""}`,
  );

  void (async () => {
    try {
      const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
      await supabaseAdmin.from("system_logs").insert({
        level: "error",
        category: "rate_limiter_alert",
        message: `Degradação no Rate Limiter Compartilhado (${reason})`,
        details: details || reason,
      });
    } catch {
      // Ignore secondary logging errors to avoid cascading failures
    }
  })();
}

function pruneBuckets(now: number) {
  for (const [key, entry] of ipBuckets.entries()) {
    if (entry.resetAt <= now) {
      ipBuckets.delete(key);
    }
  }
}

// Periodic cleanup every 2 minutes
if (typeof setInterval !== "undefined") {
  setInterval(() => {
    pruneBuckets(Date.now());
  }, 2 * 60 * 1000);
}

/**
 * Checks if a request from an IP has exceeded rate limit.
 * Uses bounded memory with eviction when max capacity is reached.
 */
export function checkRateLimit(
  ip: string,
  maxRequests: number = 30,
  windowMs: number = 60 * 1000,
): boolean {
  if (!ip) return true;

  const now = Date.now();

  // If map exceeds max capacity, do an immediate prune
  if (ipBuckets.size >= MAX_BUCKET_ENTRIES) {
    pruneBuckets(now);
    // If still over capacity, evict oldest entry to prevent memory exhaustion
    if (ipBuckets.size >= MAX_BUCKET_ENTRIES) {
      const firstKey = ipBuckets.keys().next().value;
      if (firstKey) ipBuckets.delete(firstKey);
    }
  }

  const entry = ipBuckets.get(ip);

  if (!entry || entry.resetAt <= now) {
    ipBuckets.set(ip, {
      count: 1,
      resetAt: now + windowMs,
    });
    return true;
  }

  if (entry.count >= maxRequests) {
    return false;
  }

  entry.count += 1;
  return true;
}

/**
 * Distributed two-tier rate limiter (L1 bounded memory + L2 shared PostgreSQL `check_rate_limit` RPC).
 * Persists across restarts and coordinates rate limits across multiple server instances.
 * Fails safely if the shared database check errors out: triggers an operational alert,
 * enforces a strict degraded cap in development if the migration is pending, and fails closed
 * on database errors in production.
 */
export async function checkSharedRateLimit(
  key: string,
  maxRequests: number = 30,
  windowMs: number = 60 * 1000,
): Promise<boolean> {
  if (!key) return false;

  // L1 fast in-memory check blocks local bursts without hitting the database
  if (!checkRateLimit(key, maxRequests, windowMs)) {
    return false;
  }

  // L2 shared database check across instances and restarts
  try {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const windowSeconds = Math.max(1, Math.ceil(windowMs / 1000));
    const { data, error } = await (supabaseAdmin.rpc as any)("check_rate_limit", {
      _key: key.slice(0, 200),
      _max_requests: maxRequests,
      _window_seconds: windowSeconds,
    });

    if (error) {
      emitRateLimitOperationalAlert(error.code || "RPC_ERROR", error.message);

      // In production, fail closed when the shared rate-limit store fails
      if (process.env.NODE_ENV === "production") {
        return false;
      }

      // In non-production, enforce a tightened degraded L1 ceiling (1/3 of normal quota)
      const entry = ipBuckets.get(key);
      const degradedMax = Math.max(1, Math.floor(maxRequests / 3));
      return Boolean(entry && entry.count <= degradedMax);
    }

    return data === true;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    emitRateLimitOperationalAlert("EXCEPTION", msg);

    if (process.env.NODE_ENV === "production") {
      return false;
    }

    const entry = ipBuckets.get(key);
    const degradedMax = Math.max(1, Math.floor(maxRequests / 3));
    return Boolean(entry && entry.count <= degradedMax);
  }
}

/**
 * Extracts and sanitizes client IP.
 * Strictly trusts only the configured reverse proxy header (`TRUSTED_PROXY_HEADER`,
 * defaulting to `x-forwarded-for` / `x-real-ip` / `cf-connecting-ip`) when `TRUST_PROXY=true`.
 * When `TRUST_PROXY` is disabled or no proxy header is present, derives a per-client fallback
 * bucket key so different visitors are never grouped into a single global `127.0.0.1` quota.
 */
export function getClientIp(request: Request): string {
  const trustProxy =
    process.env.TRUST_PROXY === "true" || process.env.TRUST_PROXY === "1";

  if (trustProxy) {
    const configuredHeader = process.env.TRUSTED_PROXY_HEADER?.trim().toLowerCase();
    if (configuredHeader) {
      const rawVal = request.headers.get(configuredHeader);
      if (rawVal) {
        const parts = rawVal
          .split(",")
          .map((p) => p.trim())
          .filter(Boolean);
        const candidate = parts[parts.length - 1];
        if (candidate) return sanitizeIp(candidate);
      }
    }

    const cfIp = request.headers.get("cf-connecting-ip");
    if (cfIp) return sanitizeIp(cfIp);

    const xRealIp = request.headers.get("x-real-ip");
    if (xRealIp) return sanitizeIp(xRealIp);

    const forwarded = request.headers.get("x-forwarded-for");
    if (forwarded) {
      // Take the rightmost IP appended by the immediate trusted reverse proxy
      const parts = forwarded
        .split(",")
        .map((p) => p.trim())
        .filter(Boolean);
      const candidate = parts[parts.length - 1];
      if (candidate) return sanitizeIp(candidate);
    }
  } else if (process.env.NODE_ENV === "production") {
    emitRateLimitOperationalAlert(
      "TRUST_PROXY_DISABLED",
      "TRUST_PROXY não está habilitado em produção; verifique a configuração do proxy reverso.",
    );
  }

  // Fallback: isolate local/unproxied callers by request fingerprint so a single visitor
  // cannot exhaust a global 127.0.0.1 bucket for all users.
  const ua = request.headers.get("user-agent") || "";
  const lang = request.headers.get("accept-language") || "";
  const authHint = (
    request.headers.get("authorization") ||
    request.headers.get("cookie") ||
    ""
  ).slice(0, 64);
  const fingerprint = simpleFingerprint(`${ua}|${lang}|${authHint}`);
  return `127.0.0.1:${fingerprint}`;
}

function simpleFingerprint(input: string): string {
  let hash = 2166136261;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

function sanitizeIp(rawIp: string): string {
  // Strip everything except valid IPv4/IPv6 characters
  const cleaned = rawIp.replace(/[^0-9a-fA-F:.]/g, "").slice(0, 45);
  return cleaned || "127.0.0.1";
}
