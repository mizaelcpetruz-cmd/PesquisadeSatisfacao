import { createFileRoute } from "@tanstack/react-router";
import crypto from "crypto";
import { isHighEntropySecret, getSafeBaseUrl } from "@/core/config/env.server";
import { LogCleanupService } from "@/server/services/log-cleanup.service";
import { ConnectionCheckService } from "@/server/services/connection-check.service";
import { SurveyRetryService } from "@/server/services/survey-retry.service";
import { SurveyProcessorService } from "@/server/services/survey-processor.service";
import { getBrazilTimeString } from "@/core/utils/date.utils";

/**
 * Public cron endpoint. Configure pg_cron (or external scheduler) to POST here.
 * Auth: strictly requires `apikey` or `x-cron-key` matching CRON_SECRET with timing-safe comparison.
 */
function isAuthorizedKey(providedKey: string | null): boolean {
  if (!providedKey) return false;
  const expectedKey = process.env.CRON_SECRET;
  if (!expectedKey) {
    console.error("[CRON] Execução bloqueada: CRON_SECRET não configurado no servidor.");
    return false;
  }

  if (process.env.NODE_ENV === "production" && !isHighEntropySecret(expectedKey)) {
    console.error(
      "[CRON] Execução bloqueada: CRON_SECRET deve ter no mínimo 32 caracteres aleatórios com alta entropia em produção.",
    );
    return false;
  }

  try {
    const a = Buffer.from(providedKey);
    const b = Buffer.from(expectedKey);
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
  } catch {
    return false;
  }
}

export const Route = createFileRoute("/api/public/cron/run")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const key = request.headers.get("apikey") || request.headers.get("x-cron-key");
        if (!isAuthorizedKey(key)) {
          return new Response("Unauthorized", { status: 401 });
        }

        const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

        // 1. Limpeza automática de logs antigos do sistema (manter no máximo 90 dias)
        await LogCleanupService.cleanOldLogs();

        console.log("[CRON] Execução de rotinas do sistema iniciada.");
        const now = new Date();
        const currentHourMin = getBrazilTimeString(now);

        // Carregar configurações do app
        const { data: appSettings } = await supabaseAdmin
          .from("app_settings")
          .select("*")
          .eq("id", 1)
          .maybeSingle();

        type AppSettingsDataRow = {
          current_environment?: string | null;
          retry_interval_hours?: number | null;
          max_retry_attempts?: number | null;
          blocked_subgroups?: string[] | null;
          auto_dispatch_paused?: boolean | null;
          max_dispatches_per_run?: number | null;
          retry_window_birthday_same_day?: boolean | null;
          retry_window_winback_hours?: number | null;
          retry_window_campaigns_hours?: number | null;
        };

        const appSettingsRow = (appSettings || {
          current_environment: "test",
          retry_interval_hours: 24,
          max_retry_attempts: 3,
          blocked_subgroups: [],
          auto_dispatch_paused: false,
          max_dispatches_per_run: 100,
        }) as AppSettingsDataRow;

        const currentEnv = appSettingsRow.current_environment || "test";
        const retryIntervalHours = appSettingsRow.retry_interval_hours ?? 24;
        const maxRetryAttempts = appSettingsRow.max_retry_attempts ?? 3;
        const blockedSubgroups = appSettingsRow.blocked_subgroups || [];
        const autoDispatchPaused = Boolean(appSettingsRow.auto_dispatch_paused);
        const maxDispatchesPerRun = appSettingsRow.max_dispatches_per_run ?? null;
        const baseUrl = getSafeBaseUrl(request);

        // 2. REGRA: Teste de Conexão Diário (no máximo 1x por dia; alerta por transição de estado)
        const connectionStatus = await ConnectionCheckService.checkAllConnections({ now });

        // 3. REGRA: Reenvio de Pesquisas Falhas via WhatsApp (com trava atômica e janela por categoria)
        const retryResult = await SurveyRetryService.retryFailedSurveys(
          currentEnv,
          retryIntervalHours,
          maxRetryAttempts,
          {
            now,
            autoDispatchPaused,
            retryWindows: {
              birthdaySameDay: appSettingsRow.retry_window_birthday_same_day ?? true,
              winbackHours: appSettingsRow.retry_window_winback_hours ?? 48,
              campaignsHours: appSettingsRow.retry_window_campaigns_hours ?? 48,
            },
          },
        );

        // 4. Execução dos agendamentos ativos (WhatsApp) com reserva atômica, limite e resumo
        const scheduleSummary = await SurveyProcessorService.processSchedules(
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

        return new Response(
          JSON.stringify({
            ok: true,
            autoDispatchPaused,
            connectionSkipped: connectionStatus.skipped ?? false,
            retry: retryResult,
            processed: scheduleSummary,
          }),
          {
            status: 200,
            headers: { "Content-Type": "application/json" },
          },
        );
      },
    },
  },
});
