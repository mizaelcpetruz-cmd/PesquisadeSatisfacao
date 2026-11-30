import { supabaseAdmin } from "@/integrations/supabase/client.server";

export class LogCleanupService {
  /**
   * Automatically purges logs older than 90 days and webhook events older than 7 days.
   */
  static async cleanOldLogs(retentionDays = 90): Promise<void> {
    try {
      const thresholdDate = new Date();
      thresholdDate.setDate(thresholdDate.getDate() - retentionDays);
      const thresholdStr = thresholdDate.toISOString();

      const { error, count } = await supabaseAdmin
        .from("system_logs")
        .delete({ count: "exact" })
        .lt("created_at", thresholdStr);

      if (error) {
        console.error("[LogCleanupService] Falha ao limpar logs antigos:", error.message);
      } else if (count && count > 0) {
        console.log(
          `[LogCleanupService] ${count} registros de logs antigos removidos com sucesso.`,
        );
      }

      // Purge webhook deduplication events older than 7 days
      const webhookThreshold = new Date(Date.now() - 7 * 24 * 3600 * 1000).toISOString();
      await supabaseAdmin
        .from("webhook_events")
        .delete({ count: "exact" })
        .lt("created_at", webhookThreshold);

      // Purge expired distributed rate limit buckets
      const nowIso = new Date().toISOString();
      await (supabaseAdmin.from as any)("rate_limit_buckets")
        .delete()
        .lt("reset_at", nowIso);
    } catch (err) {
      console.error("[LogCleanupService] Erro inesperado na limpeza de logs:", err);
    }
  }
}
