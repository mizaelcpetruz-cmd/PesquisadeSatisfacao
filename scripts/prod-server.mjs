#!/usr/bin/env node
/**
 * Production HTTP Server for Petruz Conecta (TanStack Start SSR).
 * Replaces `vite preview` in production with a dedicated Node.js HTTP server
 * that serves prebuilt static assets from `dist/client` and dispatches SSR/API
 * requests to `dist/server/server.js`.
 */
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, "..");
const CLIENT_DIR = path.resolve(ROOT_DIR, "dist", "client");
const SERVER_ENTRY_PATH = path.resolve(ROOT_DIR, "dist", "server", "server.js");

const PORT = Number(process.env.PORT || 4046);
const HOST = process.env.HOST || "0.0.0.0";

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".txt": "text/plain; charset=utf-8",
};

if (!fs.existsSync(SERVER_ENTRY_PATH)) {
  console.error(
    `[ProdServer] Build de produção não encontrado em ${SERVER_ENTRY_PATH}. Execute 'npm run build' antes de iniciar.`,
  );
  process.exit(1);
}

const serverModule = await import(pathToFileURL(SERVER_ENTRY_PATH).href);
const appHandler = serverModule.default ?? serverModule;

if (!appHandler || typeof appHandler.fetch !== "function") {
  console.error("[ProdServer] O módulo dist/server/server.js não exporta um handler fetch válido.");
  process.exit(1);
}

function tryServeStatic(req, res) {
  if (req.method !== "GET" && req.method !== "HEAD") return false;
  const rawUrl = req.url || "/";
  const pathname = decodeURIComponent(rawUrl.split("?")[0]);
  if (pathname === "/" || pathname.startsWith("/api/")) return false;

  const candidatePath = path.resolve(CLIENT_DIR, `.${pathname}`);
  // Prevent path traversal outside dist/client
  if (!candidatePath.startsWith(CLIENT_DIR + path.sep)) {
    return false;
  }

  try {
    const stat = fs.statSync(candidatePath);
    if (!stat.isFile()) return false;

    const ext = path.extname(candidatePath).toLowerCase();
    const contentType = MIME_TYPES[ext] || "application/octet-stream";
    const isImmutableAsset = pathname.startsWith("/assets/");

    res.statusCode = 200;
    res.setHeader("Content-Type", contentType);
    res.setHeader("Content-Length", stat.size);
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader(
      "Cache-Control",
      isImmutableAsset ? "public, max-age=31536000, immutable" : "public, max-age=3600",
    );

    if (req.method === "HEAD") {
      res.end();
      return true;
    }

    fs.createReadStream(candidatePath).pipe(res);
    return true;
  } catch {
    return false;
  }
}

const MAX_REQUEST_BODY_BYTES = 2 * 1024 * 1024;

async function readRequestBody(req) {
  const chunks = [];
  let totalBytes = 0;
  for await (const chunk of req) {
    const buffer = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
    totalBytes += buffer.length;
    if (totalBytes > MAX_REQUEST_BODY_BYTES) {
      req.resume();
      const error = new Error("Request body too large");
      error.statusCode = 413;
      throw error;
    }
    chunks.push(buffer);
  }
  return Buffer.concat(chunks);
}

const server = http.createServer(async (req, res) => {
  try {
    if (tryServeStatic(req, res)) {
      return;
    }

    let origin;
    if (process.env.APP_URL) {
      origin = new URL(process.env.APP_URL).origin;
    } else {
      const forwardedProtocol =
        process.env.TRUST_PROXY === "true"
          ? String(req.headers["x-forwarded-proto"] || "").split(",")[0].trim().toLowerCase()
          : "";
      const protocol = forwardedProtocol === "https" ? "https" : "http";
      const host = req.headers.host || `localhost:${PORT}`;
      if (/[\s\\/]/.test(host)) throw new Error("Invalid Host header");
      origin = `${protocol}://${host}`;
    }
    const fullUrl = new URL(req.url || "/", origin).toString();

    const headers = new Headers();
    for (const [key, value] of Object.entries(req.headers)) {
      if (Array.isArray(value)) {
        for (const v of value) headers.append(key, v);
      } else if (typeof value === "string") {
        headers.set(key, value);
      }
    }

    const method = req.method || "GET";
    const hasBody = method !== "GET" && method !== "HEAD";
    const bodyBuffer = hasBody ? await readRequestBody(req) : undefined;

    const webRequest = new Request(fullUrl, {
      method,
      headers,
      body: hasBody && bodyBuffer && bodyBuffer.length > 0 ? bodyBuffer : undefined,
    });

    const webResponse = await appHandler.fetch(webRequest, process.env, {});

    res.statusCode = webResponse.status;
    webResponse.headers.forEach((val, key) => {
      res.setHeader(key, val);
    });

    if (method === "HEAD" || !webResponse.body) {
      res.end();
      return;
    }

    const arrayBuffer = await webResponse.arrayBuffer();
    res.end(Buffer.from(arrayBuffer));
  } catch (err) {
    console.error("[ProdServer] Erro não tratado ao processar requisição:", err);
    if (!res.headersSent) {
      res.statusCode = err?.statusCode === 413 ? 413 : 500;
      res.setHeader("Content-Type", "text/plain; charset=utf-8");
      res.end(res.statusCode === 413 ? "Payload Too Large" : "Internal Server Error");
    }
  }
});

server.listen(PORT, HOST, () => {
  console.log(`[ProdServer] Servidor de produção Petruz Conecta ativo em http://${HOST}:${PORT}`);

  // Item 13: Built-in production cron trigger is OFF by default and only starts
  // when ENABLE_INTERNAL_CRON_SCHEDULER is explicitly set to "true".
  if (process.env.ENABLE_INTERNAL_CRON_SCHEDULER === "true") {
    const intervalSec = Math.max(30, Number(process.env.CRON_INTERVAL_SECONDS || 60));
    console.log(
      `[ProdServer][Scheduler] Agendador interno de produção habilitado explicitamente (intervalo: ${intervalSec}s).`,
    );
    setInterval(async () => {
      const secret = process.env.CRON_SECRET;
      if (!secret) return;
      try {
        const res = await fetch(`http://127.0.0.1:${PORT}/api/public/cron/run`, {
          method: "POST",
          headers: {
            "x-cron-key": secret,
            "Content-Type": "application/json",
          },
        });
        if (!res.ok) {
          console.warn(`[ProdServer][Scheduler] Cron retornou status ${res.status}.`);
        }
      } catch (err) {
        console.error("[ProdServer][Scheduler] Erro ao acionar endpoint de cron:", err);
      }
    }, intervalSec * 1000);
  } else {
    console.log(
      "[ProdServer][Scheduler] Agendador interno desligado por padrão (use o container 'scheduler', 'npm run cron:worker' ou defina ENABLE_INTERNAL_CRON_SCHEDULER=true).",
    );
  }
});

function shutdown(signal) {
  console.log(`[ProdServer] Sinal ${signal} recebido. Encerrando servidor...`);
  server.close(() => {
    process.exit(0);
  });
}

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
