import { supabaseAdmin } from "@/integrations/supabase/client.server";
import type { Json } from "@/integrations/supabase/types";
import { testSapConnection } from "@/integrations/sap/sap-client.server";
import { testZenviaConnection } from "@/integrations/zenvia/zenvia.server";
import { testSmtpConnection, sendEmail } from "@/integrations/email/email.server";
import { getBrazilDateString } from "@/core/utils/date.utils";

export interface IntegrationHealthResult {
  ok: boolean;
  message: string;
}

export interface ConnectionCheckResult {
  sap: IntegrationHealthResult;
  zenvia: IntegrationHealthResult;
  smtp: IntegrationHealthResult;
  skipped?: boolean;
  alertSent?: boolean;
  recoverySent?: boolean;
}

interface PersistedConnectionState {
  sap?: IntegrationHealthResult;
  zenvia?: IntegrationHealthResult;
  smtp?: IntegrationHealthResult;
}

export class ConnectionCheckService {
  /**
   * Tests external infrastructure connections (SAP SL, Zenvia WhatsApp, SMTP Email).
   * - Runs the full check at most once per calendar day (America/Belem), unless `force` is true.
   * - Sends an alert email and logs an error ONLY when an integration transitions from healthy to failed,
   *   and sends a recovery notification when it transitions from failed back to healthy.
   * - Persists the last state of each integration and the last check timestamp in `app_settings`.
   */
  static async checkAllConnections(options?: {
    now?: Date;
    force?: boolean;
  }): Promise<ConnectionCheckResult> {
    const now = options?.now ?? new Date();
    const force = options?.force ?? false;
    const todayStr = getBrazilDateString(now);

    const { data: settingsRow } = await supabaseAdmin
      .from("app_settings")
      .select("*")
      .eq("id", 1)
      .maybeSingle();

    const rawSettings = (settingsRow ?? {}) as Record<string, unknown>;
    const lastCheckAt =
      typeof rawSettings.last_connection_check_at === "string"
        ? rawSettings.last_connection_check_at
        : null;
    const persistedState =
      (rawSettings.last_connection_state as PersistedConnectionState | null) ?? null;

    const prevSapOk =
      typeof rawSettings.last_sap_ok === "boolean"
        ? rawSettings.last_sap_ok
        : typeof persistedState?.sap?.ok === "boolean"
          ? persistedState.sap.ok
          : null;
    const prevZenviaOk =
      typeof rawSettings.last_zenvia_ok === "boolean"
        ? rawSettings.last_zenvia_ok
        : typeof persistedState?.zenvia?.ok === "boolean"
          ? persistedState.zenvia.ok
          : null;
    const prevSmtpOk =
      typeof rawSettings.last_smtp_ok === "boolean"
        ? rawSettings.last_smtp_ok
        : typeof persistedState?.smtp?.ok === "boolean"
          ? persistedState.smtp.ok
          : null;

    if (!force && lastCheckAt) {
      const lastCheckDate = new Date(lastCheckAt);
      if (!isNaN(lastCheckDate.getTime()) && getBrazilDateString(lastCheckDate) === todayStr) {
        return {
          sap: persistedState?.sap ?? {
            ok: prevSapOk ?? true,
            message: "Verificação diária já executada hoje.",
          },
          zenvia: persistedState?.zenvia ?? {
            ok: prevZenviaOk ?? true,
            message: "Verificação diária já executada hoje.",
          },
          smtp: persistedState?.smtp ?? {
            ok: prevSmtpOk ?? true,
            message: "Verificação diária já executada hoje.",
          },
          skipped: true,
          alertSent: false,
          recoverySent: false,
        };
      }
    }

    console.log("[ConnectionCheckService] Iniciando teste diário de conexões...");

    const [sapRes, zenviaRes, smtpRes] = await Promise.all([
      testSapConnection(),
      testZenviaConnection(),
      testSmtpConnection(),
    ]);

    // Identify state transitions:
    // Degraded: previously healthy (true) or first check (null) -> now failing (false)
    const newlyFailed: string[] = [];
    if (!sapRes.ok && prevSapOk !== false) {
      newlyFailed.push(`SAP Service Layer: ${sapRes.message}`);
    }
    if (!zenviaRes.ok && prevZenviaOk !== false) {
      newlyFailed.push(`Zenvia WhatsApp: ${zenviaRes.message}`);
    }
    if (!smtpRes.ok && prevSmtpOk !== false) {
      newlyFailed.push(`Servidor SMTP: ${smtpRes.message}`);
    }

    // Recovered: previously failing (false) -> now healthy (true)
    const newlyRecovered: string[] = [];
    if (sapRes.ok && prevSapOk === false) {
      newlyRecovered.push(`SAP Service Layer: ${sapRes.message}`);
    }
    if (zenviaRes.ok && prevZenviaOk === false) {
      newlyRecovered.push(`Zenvia WhatsApp: ${zenviaRes.message}`);
    }
    if (smtpRes.ok && prevSmtpOk === false) {
      newlyRecovered.push(`Servidor SMTP: ${smtpRes.message}`);
    }

    const allCurrentFailures: string[] = [];
    if (!sapRes.ok) allCurrentFailures.push(`SAP: ${sapRes.message}`);
    if (!zenviaRes.ok) allCurrentFailures.push(`Zenvia: ${zenviaRes.message}`);
    if (!smtpRes.ok) allCurrentFailures.push(`SMTP: ${smtpRes.message}`);

    const statusSummary =
      allCurrentFailures.length === 0
        ? `OK (SAP: ${sapRes.message}, Zenvia: ${zenviaRes.message}, SMTP: ${smtpRes.message})`
        : `FALHA (${allCurrentFailures.join(", ")})`;

    const nowIso = now.toISOString();
    const statePayload: PersistedConnectionState = {
      sap: sapRes,
      zenvia: zenviaRes,
      smtp: smtpRes,
    };

    const fullUpdate = await supabaseAdmin
      .from("app_settings")
      .update({
        last_connection_check_at: nowIso,
        last_connection_check_status: statusSummary,
        last_sap_ok: sapRes.ok,
        last_zenvia_ok: zenviaRes.ok,
        last_smtp_ok: smtpRes.ok,
        last_connection_state: statePayload as unknown as Json,
      })
      .eq("id", 1);

    if (fullUpdate.error) {
      // Fallback if new columns are not applied yet
      await supabaseAdmin
        .from("app_settings")
        .update({
          last_connection_check_at: nowIso,
          last_connection_check_status: statusSummary,
        })
        .eq("id", 1);
    }

    let alertSent = false;
    let recoverySent = false;

    if (newlyFailed.length > 0) {
      console.error("[ConnectionCheckService] Novas falhas detectadas:", newlyFailed);

      await supabaseAdmin.from("system_logs").insert({
        level: "error",
        category: "connection_check",
        message: `Falha detectada na verificação de conexões: ${newlyFailed.join("; ")}`,
        details: JSON.stringify({
          transition: "degraded",
          newlyFailed,
          sap: sapRes,
          zenvia: zenviaRes,
          smtp: smtpRes,
        }),
      });

      if (process.env.DISABLE_ALERTS !== "true" && smtpRes.ok) {
        alertSent = await ConnectionCheckService.notifySupervisors(
          "⚠️ Alerta de Conectividade - Pesquisa Petruz",
          `<h2>Alerta de Falha de Conectividade</h2>
            <p>As seguintes integrações passaram do estado saudável para falha:</p>
            <ul>${newlyFailed.map((f) => `<li><strong>${f}</strong></li>`).join("")}</ul>
            <p>Por favor, verifique as credenciais e a disponibilidade no painel de configurações.</p>`,
        );
      }
    }

    if (newlyRecovered.length > 0) {
      console.log("[ConnectionCheckService] Integrações restabelecidas:", newlyRecovered);

      await supabaseAdmin.from("system_logs").insert({
        level: "info",
        category: "connection_check",
        message: `Conexões restabelecidas com sucesso: ${newlyRecovered.join("; ")}`,
        details: JSON.stringify({
          transition: "recovered",
          newlyRecovered,
          sap: sapRes,
          zenvia: zenviaRes,
          smtp: smtpRes,
        }),
      });

      if (process.env.DISABLE_ALERTS !== "true" && smtpRes.ok) {
        recoverySent = await ConnectionCheckService.notifySupervisors(
          "✅ Conectividade Restabelecida - Pesquisa Petruz",
          `<h2>Conectividade Normalizada</h2>
            <p>As integrações abaixo voltaram a operar normalmente:</p>
            <ul>${newlyRecovered.map((f) => `<li><strong>${f}</strong></li>`).join("")}</ul>`,
        );
      }
    }

    if (allCurrentFailures.length === 0 && newlyRecovered.length === 0) {
      console.log("[ConnectionCheckService] Todas as conexões externas estão 100% funcionais.");
    }

    return {
      sap: sapRes,
      zenvia: zenviaRes,
      smtp: smtpRes,
      skipped: false,
      alertSent,
      recoverySent,
    };
  }

  private static async notifySupervisors(subject: string, html: string): Promise<boolean> {
    try {
      const { data: supervisors } = await supabaseAdmin
        .from("profiles")
        .select("email, user_roles!inner(role)")
        .eq("user_roles.role", "admin");

      const emails = (supervisors ?? [])
        .map((s: { email?: string | null }) => s.email)
        .filter(Boolean) as string[];
      if (emails.length === 0) return false;

      await sendEmail({
        to: emails.join(", "),
        subject,
        html,
      });
      return true;
    } catch (e) {
      console.error("[ConnectionCheckService] Falha ao enviar e-mail aos supervisores:", e);
      return false;
    }
  }
}
