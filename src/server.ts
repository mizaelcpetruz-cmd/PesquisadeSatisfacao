import "./core/errors/error-capture";

import { consumeLastCapturedError } from "./core/errors/error-capture";
import { renderErrorPage } from "./core/errors/error-page";
import { withSecurityHeaders, withHtmlNonceAndSecurityHeaders } from "./core/security/http-safety";
import { getServerEnv, getSafeBaseUrl } from "./core/config/env.server";

type ServerEntry = {
  fetch: (request: Request, env: unknown, ctx: unknown) => Promise<Response> | Response;
};

let serverEntryPromise: Promise<ServerEntry> | undefined;

async function getServerEntry(): Promise<ServerEntry> {
  if (!serverEntryPromise) {
    serverEntryPromise = import("@tanstack/react-start/server-entry").then(
      (m) => (m.default ?? m) as ServerEntry,
    );
  }
  return serverEntryPromise;
}

// h3 swallows in-handler throws into a normal 500 Response with body
// {"unhandled":true,"message":"HTTPError"} — try/catch alone never fires for those.
async function normalizeCatastrophicSsrResponse(response: Response): Promise<Response> {
  if (response.status < 500) return response;
  const contentType = response.headers.get("content-type") ?? "";
  if (!contentType.includes("application/json")) return response;

  const body = await response.clone().text();
  if (!body.includes('"unhandled":true') || !body.includes('"message":"HTTPError"')) {
    return response;
  }

  console.error(consumeLastCapturedError() ?? new Error(`h3 swallowed SSR error: ${body}`));
  return new Response(renderErrorPage(), {
    status: 500,
    headers: { "content-type": "text/html; charset=utf-8" },
  });
}

const runtimeNodeEnv = process.env["NODE_ENV"] || "development";

if (runtimeNodeEnv === "production") {
  // Fail-fast at server startup if any required secret or APP_URL is missing or low-entropy
  getServerEnv();
} else {
  // Item 13: In development (`npm run dev`), automatically trigger the cron cycle every 60 seconds.
  const g = globalThis as unknown as {
    __petruzDevCronStarted?: boolean;
    __petruzDevCronRunning?: boolean;
  };

  if (!g.__petruzDevCronStarted) {
    g.__petruzDevCronStarted = true;
    console.log(
      "[DevScheduler] Agendador automático de desenvolvimento ativo (ciclo a cada 60s).",
    );

    setInterval(async () => {
      if (g.__petruzDevCronRunning) return;
      g.__petruzDevCronRunning = true;
      try {
        const [
          { supabaseAdmin },
          { LogCleanupService },
          { ConnectionCheckService },
          { SurveyRetryService },
          { SurveyProcessorService },
          { getBrazilTimeString },
        ] = await Promise.all([
          import("@/integrations/supabase/client.server"),
          import("@/server/services/log-cleanup.service"),
          import("@/server/services/connection-check.service"),
          import("@/server/services/survey-retry.service"),
          import("@/server/services/survey-processor.service"),
          import("@/core/utils/date.utils"),
        ]);

        const now = new Date();
        const currentHourMin = getBrazilTimeString(now);

        await LogCleanupService.cleanOldLogs();

        const { data: appSettings } = await supabaseAdmin
          .from("app_settings")
          .select("*")
          .eq("id", 1)
          .maybeSingle();

        const row = (appSettings ?? {}) as Record<string, unknown>;
        const currentEnv = (row.current_environment as string) || "test";
        const retryIntervalHours =
          typeof row.retry_interval_hours === "number" ? row.retry_interval_hours : 24;
        const maxRetryAttempts =
          typeof row.max_retry_attempts === "number" ? row.max_retry_attempts : 3;
        const blockedSubgroups = Array.isArray(row.blocked_subgroups)
          ? (row.blocked_subgroups as string[])
          : [];
        const autoDispatchPaused = Boolean(row.auto_dispatch_paused);
        const maxDispatchesPerRun =
          typeof row.max_dispatches_per_run === "number" ? row.max_dispatches_per_run : null;
        const baseUrl = getSafeBaseUrl();

        await ConnectionCheckService.checkAllConnections({ now });
        await SurveyRetryService.retryFailedSurveys(
          currentEnv,
          retryIntervalHours,
          maxRetryAttempts,
          {
            now,
            autoDispatchPaused,
          },
        );
        await SurveyProcessorService.processSchedules(
          currentEnv,
          blockedSubgroups,
          maxRetryAttempts,
          baseUrl,
          currentHourMin,
          {
            now,
            autoDispatchPaused,
            maxDispatchesPerRun,
          },
        );
      } catch (err) {
        console.error("[DevScheduler] Erro na execução automática do cron em dev:", err);
      } finally {
        g.__petruzDevCronRunning = false;
      }
    }, 60 * 1000);
  }
}

export default {
  async fetch(request: Request, env: unknown, ctx: unknown) {
    try {
      const handler = await getServerEntry();
      const response = await handler.fetch(request, env, ctx);
      const normalized = await normalizeCatastrophicSsrResponse(response);
      return await withHtmlNonceAndSecurityHeaders(normalized);
    } catch (error) {
      console.error(error);
      return withSecurityHeaders(
        new Response(renderErrorPage(), {
          status: 500,
          headers: { "content-type": "text/html; charset=utf-8" },
        }),
        { allowScripts: false },
      );
    }
  },
};
