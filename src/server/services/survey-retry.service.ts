import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { getSafeBaseUrl } from "@/core/config/env.server";
import {
  sendWhatsAppTemplate,
  sendWhatsAppText,
  renderTemplate,
  buildTemplateVariables,
} from "@/integrations/zenvia/zenvia.server";
import {
  isBusinessDay,
  isCommercialHour,
  getBrazilTimeString,
} from "@/core/utils/date.utils";
import { hasExplicitSurveyConsent } from "@/integrations/sap/sap-client.server";

export class SurveyRetryService {
  /**
   * Atomically reserves a failed survey before attempting to resend, preventing concurrent
   * cron runs or operators from dispatching the same survey twice.
   * Ensures DB update errors are checked and a successfully sent message is never left as 'failed'.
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

      const { data: failedSurveys, error: queryErr } = await supabaseAdmin
        .from("surveys")
        .select("*, message_templates(*)")
        .eq("status", "failed")
        .eq("environment", currentEnv)
        .lt("retry_count", maxRetryAttempts)
        .lte("updated_at", retryCutoff);

      if (queryErr) {
        console.error("[SurveyRetryService] Erro ao consultar pesquisas com falha:", queryErr.message);
        return;
      }

      if (!failedSurveys || failedSurveys.length === 0) {
        console.log("[SurveyRetryService] Nenhuma pesquisa elegível para reenvio no momento.");
        return;
      }

      console.log(
        `[SurveyRetryService] Encontradas ${failedSurveys.length} pesquisas candidatas ao reenvio via WhatsApp.`,
      );

      const { getBusinessPartnerContact, pickPhone } =
        await import("@/integrations/sap/sap-client.server");
      const { validateAndFormatE164Mobile } = await import("@/core/utils/phone.utils");

      for (const survey of failedSurveys) {
        const previousAttempts = survey.retry_count || 0;
        const attempts = previousAttempts + 1;
        const reservationIso = new Date().toISOString();

        // 1. ATOMIC RESERVATION: transition status from 'failed' -> 'pending' matching current retry_count.
        // Only one concurrent worker can win this update. Also enforces surveys_active_doc_entry_env_uidx!
        const { data: reservedRow, error: reserveErr } = await supabaseAdmin
          .from("surveys")
          .update({
            status: "pending",
            retry_count: attempts,
            updated_at: reservationIso,
          })
          .eq("id", survey.id)
          .eq("status", "failed")
          .eq("retry_count", previousAttempts)
          .select("id, retry_count")
          .maybeSingle();

        if (reserveErr) {
          if (reserveErr.code === "23505" || reserveErr.message.includes("duplicate")) {
            console.warn(
              `[SurveyRetryService] Pesquisa ${survey.id} (NF ${survey.sap_doc_num}) já possui outro registro ativo para a mesma NF/ambiente. Encerrando retentativas.`,
            );
            const { error: dupUpdateErr } = await supabaseAdmin
              .from("surveys")
              .update({
                retry_count: maxRetryAttempts,
                updated_at: new Date().toISOString(),
                error_message:
                  "Reenvio cancelado: já existe uma pesquisa ativa para esta Nota Fiscal e ambiente.",
              })
              .eq("id", survey.id)
              .eq("status", "failed");
            if (dupUpdateErr) {
              console.error(
                `[SurveyRetryService] Erro ao encerrar duplicata ${survey.id}:`,
                dupUpdateErr.message,
              );
            }
            continue;
          }
          console.error(
            `[SurveyRetryService] Falha ao reservar pesquisa ${survey.id} para reenvio:`,
            reserveErr.message,
          );
          continue;
        }

        if (!reservedRow) {
          // Another concurrent cron instance or operator already claimed this survey
          continue;
        }

        let lastError = "";
        let stopRetrying = false;

        // 2. Re-validate consent (provisional pilot rule: block empty/null/0) and official phone from SAP
        let bp: Awaited<ReturnType<typeof getBusinessPartnerContact>> = null;
        try {
          bp = await getBusinessPartnerContact(survey.card_code, true);
        } catch (bpErr) {
          lastError = `Falha ao validar parceiro no SAP: ${bpErr instanceof Error ? bpErr.message : String(bpErr)}`;
        }

        if (!bp) {
          lastError = lastError || "Parceiro de negócios não confirmado no SAP (envio abortado).";
        } else {
          const consent = hasExplicitSurveyConsent(bp.U_RecebePesquisa);
          if (!consent.allowed) {
            stopRetrying = true;
            lastError =
              consent.reason ||
              "Reenvio cancelado: consentimento (U_RecebePesquisa) ausente ou recusado no SAP.";
          } else {
            const sapPhone = pickPhone(bp);
            const phoneCheck = validateAndFormatE164Mobile(sapPhone);
            if (!phoneCheck.valid || !phoneCheck.e164) {
              lastError =
                phoneCheck.error || "Cliente sem telefone celular / WhatsApp cadastrado no SAP.";
            } else {
              const officialPhone = phoneCheck.e164;
              const template = survey.message_templates;
              const baseUrl = getSafeBaseUrl();
              const vars = buildTemplateVariables({
                contactName: survey.contact_name,
                cardName: survey.card_name,
                docNum: survey.sap_doc_num,
                formattedDate: survey.invoice_date,
                salespersonName: survey.salesperson_name,
                surveyId: survey.id,
                baseUrl,
              });

              let sentMessageId: string | null = null;
              try {
                if (template?.zenvia_template_id) {
                  const res = await sendWhatsAppTemplate({
                    to: officialPhone,
                    templateId: template.zenvia_template_id,
                    fields: vars,
                  });
                  sentMessageId = res.id;
                } else if (template?.body) {
                  const body = renderTemplate(template.body, vars);
                  const res = await sendWhatsAppText({ to: officialPhone, text: body });
                  sentMessageId = res.id;
                } else {
                  lastError = "Modelo de mensagem ausente ou vazio para reenvio.";
                }
              } catch (wErr) {
                lastError = `Reenvio WhatsApp falhou: ${wErr instanceof Error ? wErr.message : String(wErr)}`;
              }

              // 3. If WhatsApp message was sent, update status to 'sent' and verify DB result.
              // Note: Even if the DB update fails transiently, the row is 'pending' (NOT 'failed'),
              // so it will NEVER be picked up as 'failed' and sent again!
              if (sentMessageId) {
                const sentUpdatePayload = {
                  status: "sent",
                  phone: officialPhone,
                  sent_at: new Date().toISOString(),
                  zenvia_message_id: sentMessageId,
                  retry_count: attempts,
                  updated_at: new Date().toISOString(),
                  error_message: null,
                };

                let { error: sentUpdateErr } = await supabaseAdmin
                  .from("surveys")
                  .update(sentUpdatePayload)
                  .eq("id", survey.id);

                if (sentUpdateErr) {
                  console.error(
                    `[SurveyRetryService] Erro ao atualizar pesquisa ${survey.id} para 'sent' após envio (retentando update):`,
                    sentUpdateErr.message,
                  );
                  const retryUpdate = await supabaseAdmin
                    .from("surveys")
                    .update(sentUpdatePayload)
                    .eq("id", survey.id);
                  sentUpdateErr = retryUpdate.error;

                  if (sentUpdateErr) {
                    console.error(
                      `[CRITICAL][SurveyRetryService] Pesquisa ${survey.id} enviada na Zenvia (${sentMessageId}), mas update para 'sent' falhou. O registro permanece em 'pending' para evitar reenvio duplicado:`,
                      sentUpdateErr.message,
                    );
                  }
                }
                continue;
              }
            }
          }
        }

        // 4. Send did not happen or failed: revert reserved row from 'pending' back to 'failed'
        const finalRetryCount = stopRetrying ? maxRetryAttempts : attempts;
        const { error: failUpdateErr } = await supabaseAdmin
          .from("surveys")
          .update({
            status: "failed",
            retry_count: finalRetryCount,
            updated_at: new Date().toISOString(),
            error_message: stopRetrying
              ? lastError
              : `Tentativa ${attempts}/${maxRetryAttempts} falhou: ${lastError}`,
          })
          .eq("id", survey.id);

        if (failUpdateErr) {
          console.error(
            `[SurveyRetryService] Erro ao registrar falha da tentativa ${attempts} para pesquisa ${survey.id}:`,
            failUpdateErr.message,
          );
        }
      }
    } catch (err) {
      console.error("[SurveyRetryService] Erro ao processar reenvios:", err);
    }
  }
}
