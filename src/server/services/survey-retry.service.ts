import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { generateSurveyToken } from "@/core/security/survey-token";
import { getSafeBaseUrl } from "@/core/config/env.server";
import {
  sendWhatsAppTemplate,
  sendWhatsAppText,
  renderTemplate,
} from "@/integrations/zenvia/zenvia.server";
import {
  isBusinessDay,
  isCommercialHour,
  getBrazilTimeString,
  getBrazilDateString,
} from "@/core/utils/date.utils";

export class SurveyRetryService {
  /**
   * Retries WhatsApp surveys marked as 'failed' based on configured retry interval and maximum attempts.
   */
  static async retryFailedSurveys(
    currentEnv: string,
    retryIntervalHours: number,
    maxRetryAttempts: number,
  ): Promise<void> {
    const now = new Date();
    const currentHourMin = getBrazilTimeString(now);

    // Validação de Regra de Negócio: Somente em dias úteis e horário comercial (08:00 às 18:00)
    if (!isBusinessDay(now) || !isCommercialHour(currentHourMin)) {
      console.log(
        `[SurveyRetryService] Fora do horário comercial (08:00 às 18:00 em dias úteis). Reenvios automáticos em pausa.`,
      );
      return;
    }

    console.log(
      "[SurveyRetryService] Verificando pesquisas falhas para reenvio automático via WhatsApp...",
    );

    try {
      const intervalMs = retryIntervalHours * 3600 * 1000;
      const retryCutoff = new Date(now.getTime() - intervalMs).toISOString();

      const { data: failedSurveys } = await supabaseAdmin
        .from("surveys")
        .select("*, message_templates(*)")
        .eq("status", "failed")
        .eq("environment", currentEnv)
        .lt("retry_count", maxRetryAttempts)
        .lte("updated_at", retryCutoff);

      if (!failedSurveys || failedSurveys.length === 0) {
        console.log("[SurveyRetryService] Nenhuma pesquisa elegível para reenvio no momento.");
        return;
      }

      console.log(
        `[SurveyRetryService] Reenviando ${failedSurveys.length} pesquisas com falha via WhatsApp.`,
      );

      const { getBusinessPartnerContact, pickPhone } =
        await import("@/integrations/sap/sap-client.server");
      const { validateAndFormatE164Mobile } = await import("@/core/utils/phone.utils");

      for (const survey of failedSurveys) {
        const attempts = (survey.retry_count || 0) + 1;
        let success = false;
        let lastError = "";

        // Re-validate consent (opt-out) and official phone directly from SAP before retrying
        let bp: Awaited<ReturnType<typeof getBusinessPartnerContact>> = null;
        try {
          bp = await getBusinessPartnerContact(survey.card_code, true);
        } catch (bpErr) {
          lastError = `Falha ao validar parceiro no SAP: ${bpErr instanceof Error ? bpErr.message : String(bpErr)}`;
        }

        if (!bp) {
          lastError = lastError || "Parceiro de negócios não confirmado no SAP (envio abortado).";
        } else if (bp.U_RecebePesquisa === "0" || bp.U_RecebePesquisa === 0) {
          await supabaseAdmin
            .from("surveys")
            .update({
              retry_count: maxRetryAttempts,
              updated_at: new Date().toISOString(),
              error_message: "Reenvio cancelado: Cliente optou por não receber pesquisas (Opt-Out no SAP).",
            })
            .eq("id", survey.id);
          continue;
        } else {
          const sapPhone = pickPhone(bp);
          const phoneCheck = validateAndFormatE164Mobile(sapPhone);
          if (phoneCheck.valid && phoneCheck.e164) {
            const officialPhone = phoneCheck.e164;
            try {
              const template = survey.message_templates;
              const baseUrl = getSafeBaseUrl();
              const vars = {
                nome_cliente: survey.contact_name || survey.card_name || "",
                id_pedido: survey.id,
                nota_url: `${baseUrl}/api/public/nps/responder?pedido=${survey.id}&token=${generateSurveyToken(survey.id)}&nota=`,
              };

              if (template?.zenvia_template_id) {
                const res = await sendWhatsAppTemplate({
                  to: officialPhone,
                  templateId: template.zenvia_template_id,
                  fields: vars,
                });
                await supabaseAdmin
                  .from("surveys")
                  .update({
                    status: "sent",
                    phone: officialPhone,
                    zenvia_message_id: res.id,
                    retry_count: attempts,
                    updated_at: new Date().toISOString(),
                    error_message: null,
                  })
                  .eq("id", survey.id);
                success = true;
              } else if (template?.body) {
                const body = renderTemplate(template.body, vars);
                const res = await sendWhatsAppText({ to: officialPhone, text: body });
                await supabaseAdmin
                  .from("surveys")
                  .update({
                    status: "sent",
                    phone: officialPhone,
                    zenvia_message_id: res.id,
                    retry_count: attempts,
                    updated_at: new Date().toISOString(),
                    error_message: null,
                  })
                  .eq("id", survey.id);
                success = true;
              }
            } catch (wErr) {
              lastError = `Reenvio WhatsApp falhou: ${wErr instanceof Error ? wErr.message : String(wErr)}`;
            }
          } else {
            lastError =
              phoneCheck.error || "Cliente sem telefone celular / WhatsApp cadastrado no SAP.";
          }
        }

        // Update retry attempt if still failed
        if (!success) {
          await supabaseAdmin
            .from("surveys")
            .update({
              retry_count: attempts,
              updated_at: new Date().toISOString(),
              error_message: `Tentativa ${attempts}/${maxRetryAttempts} falhou: ${lastError}`,
            })
            .eq("id", survey.id);
        }
      }
    } catch (err) {
      console.error("[SurveyRetryService] Erro ao processar reenvios:", err);
    }
  }
}
