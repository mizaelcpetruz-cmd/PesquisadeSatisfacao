/**
 * HTTP Security Utilities.
 * Implements strict stream-level body reading with byte ceilings,
 * content-type verification, and nonce-based Content-Security-Policy headers.
 */
import crypto from "crypto";

function getAllowedConnectSrc(): string {
  const sources = ["'self'"];
  const rawSupabaseUrl = process.env.VITE_SUPABASE_URL?.trim();
  if (rawSupabaseUrl) {
    try {
      const parsed = new URL(rawSupabaseUrl);
      const wsProtocol = parsed.protocol === "https:" ? "wss:" : "ws:";
      sources.push(parsed.origin, `${wsProtocol}//${parsed.host}`);
    } catch {
      sources.push("https://*.supabase.co", "wss://*.supabase.co");
    }
  } else {
    sources.push("https://*.supabase.co", "wss://*.supabase.co");
  }

  if (process.env.NODE_ENV !== "production") {
    sources.push("ws://localhost:*", "ws://127.0.0.1:*", "http://localhost:*", "http://127.0.0.1:*");
  }

  return sources.join(" ");
}

export interface CspOptions {
  allowScripts?: boolean;
  nonce?: string;
  scriptHashes?: string[];
}

export function buildContentSecurityPolicy(options?: CspOptions): string {
  const allowScripts = options?.allowScripts ?? true;
  let scriptSrc = "script-src 'none'";
  if (allowScripts) {
    const tokens = ["'self'"];
    if (options?.nonce) {
      tokens.push(`'nonce-${options.nonce}'`);
    }
    if (options?.scriptHashes && options.scriptHashes.length > 0) {
      for (const h of options.scriptHashes) {
        tokens.push(`'${h}'`);
      }
    }
    scriptSrc = `script-src ${tokens.join(" ")}`;
  }

  const connectSrc = allowScripts ? `connect-src ${getAllowedConnectSrc()}` : "connect-src 'none'";

  return (
    [
      "default-src 'self'",
      scriptSrc,
      "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
      "font-src 'self' data: https://fonts.gstatic.com",
      "img-src 'self' data: blob: https:",
      connectSrc,
      "object-src 'none'",
      "base-uri 'self'",
      "form-action 'self'",
      "frame-ancestors 'none'",
    ].join("; ") + ";"
  );
}

export const STANDARD_SECURITY_HEADERS: Record<string, string> = {
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "Content-Security-Policy": buildContentSecurityPolicy({ allowScripts: true }),
};

/**
 * Reads a Request body as text while enforcing an absolute byte limit on the incoming stream.
 * Prevents memory exhaustion / DoS attacks even when Content-Length is missing or forged.
 */
export async function readLimitedBody(request: Request, maxBytes: number): Promise<string> {
  const declaredLength = request.headers.get("content-length");
  if (declaredLength) {
    const parsed = parseInt(declaredLength, 10);
    if (!isNaN(parsed) && parsed > maxBytes) {
      throw new Error(`PAYLOAD_TOO_LARGE: Tamanho declarado (${parsed} bytes) excede o limite máximo permitido (${maxBytes} bytes).`);
    }
  }

  if (!request.body) {
    return "";
  }

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        totalBytes += value.length;
        if (totalBytes > maxBytes) {
          await reader.cancel();
          throw new Error(`PAYLOAD_TOO_LARGE: O corpo da requisição excedeu o limite máximo de ${maxBytes} bytes.`);
        }
        chunks.push(value);
      }
    }
  } finally {
    reader.releaseLock();
  }

  const merged = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.length;
  }

  return new TextDecoder("utf-8").decode(merged);
}

/**
 * Helper to attach standard security headers to any Response object.
 */
export function withSecurityHeaders(response: Response, options?: CspOptions): Response {
  const csp = buildContentSecurityPolicy(options);
  try {
    for (const [key, val] of Object.entries(STANDARD_SECURITY_HEADERS)) {
      if (key === "Content-Security-Policy") {
        if (options !== undefined || !response.headers.has(key)) {
          response.headers.set(key, csp);
        }
      } else if (!response.headers.has(key)) {
        response.headers.set(key, val);
      }
    }
    if (
      process.env.NODE_ENV === "production" &&
      !response.headers.has("Strict-Transport-Security")
    ) {
      response.headers.set(
        "Strict-Transport-Security",
        "max-age=31536000; includeSubDomains; preload",
      );
    }
    return response;
  } catch {
    const headers = new Headers(response.headers);
    for (const [key, val] of Object.entries(STANDARD_SECURITY_HEADERS)) {
      if (key === "Content-Security-Policy") {
        if (options !== undefined || !headers.has(key)) {
          headers.set(key, csp);
        }
      } else if (!headers.has(key)) {
        headers.set(key, val);
      }
    }
    if (process.env.NODE_ENV === "production" && !headers.has("Strict-Transport-Security")) {
      headers.set("Strict-Transport-Security", "max-age=31536000; includeSubDomains; preload");
    }
    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  }
}

/**
 * Generates a per-request cryptographic nonce, attaches it to all <script> tags in SSR HTML
 * responses, and sets a strict Content-Security-Policy header without 'unsafe-inline'.
 */
export async function withHtmlNonceAndSecurityHeaders(response: Response): Promise<Response> {
  if (response.headers.has("Content-Security-Policy")) {
    return withSecurityHeaders(response);
  }

  const contentType = response.headers.get("content-type") ?? "";
  if (!contentType.includes("text/html")) {
    return withSecurityHeaders(response);
  }

  const nonce = crypto.randomBytes(16).toString("base64");
  const html = await response.text();
  const noncedHtml = html.replace(/<script(?![^>]*\bnonce=)/gi, `<script nonce="${nonce}"`);

  const headers = new Headers(response.headers);
  const secured = new Response(noncedHtml, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });

  return withSecurityHeaders(secured, { allowScripts: true, nonce });
}

