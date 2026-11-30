#!/usr/bin/env node
/**
 * Dedicated Production Cron Scheduler for Petruz Conecta.
 * Periodically invokes POST /api/public/cron/run with `x-cron-key: CRON_SECRET`.
 * Can run as a dedicated container in Docker Compose or as a standalone systemd/PM2 worker.
 */

const TARGET_URL =
  process.env.CRON_TARGET_URL ||
  `http://127.0.0.1:${process.env.PORT || 4046}/api/public/cron/run`;
const CRON_SECRET = process.env.CRON_SECRET || "";
const INTERVAL_SECONDS = Math.max(30, Number(process.env.CRON_INTERVAL_SECONDS || 60));
const REQUEST_TIMEOUT_MS = 55_000;

if (!CRON_SECRET || CRON_SECRET.length < 32) {
  console.error(
    "[CronScheduler] CRON_SECRET ausente ou com menos de 32 caracteres. Encerrando agendador por segurança.",
  );
  process.exit(1);
}

let isRunningTick = false;

async function runCronTick() {
  if (isRunningTick) {
    console.warn("[CronScheduler] Execução anterior ainda em andamento; ciclo atual ignorado.");
    return;
  }

  isRunningTick = true;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

  try {
    const res = await fetch(TARGET_URL, {
      method: "POST",
      headers: {
        "x-cron-key": CRON_SECRET,
        "Content-Type": "application/json",
      },
      signal: controller.signal,
    });

    if (!res.ok) {
      const text = await res.text().catch(() => "");
      console.error(
        `[CronScheduler] Falha ao acionar cron (${res.status}): ${text.slice(0, 200)}`,
      );
      return;
    }

    const data = await res.json().catch(() => ({}));
    if (Array.isArray(data.summary) && data.summary.length > 0) {
      console.log("[CronScheduler] Rotinas processadas com sucesso:", JSON.stringify(data.summary));
    }
  } catch (err) {
    console.error(
      "[CronScheduler] Erro de comunicação ao acionar endpoint do cron:",
      err instanceof Error ? err.message : String(err),
    );
  } finally {
    clearTimeout(timeout);
    isRunningTick = false;
  }
}

console.log(
  `[CronScheduler] Agendador de produção iniciado. Alvo: ${TARGET_URL} | Intervalo: ${INTERVAL_SECONDS}s`,
);

// Initial delay of 10s to let the web server finish booting
setTimeout(() => {
  void runCronTick();
  setInterval(() => {
    void runCronTick();
  }, INTERVAL_SECONDS * 1000);
}, 10_000);
