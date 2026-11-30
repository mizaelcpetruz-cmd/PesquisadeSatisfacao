import crypto from "node:crypto";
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
  getBrazilDateString,
  getBrazilTimeString,
  formatLocalizedDate,
} from "@/core/utils/date.utils";
import { hasExplicitSurveyConsent } from "@/integrations/sap/sap-client.server";

const DEFAULT_RETRY_LOCK_TTL_MS = 10 * 60 * 1000; // 10 minutes

export interface RetryWindowConfig {
  birthdaySameDay?: boolean;
  winbackHours?: number;
  campaignsHours?: number;
  npsHours?: number | null;
}

export interface RetryFailedSurveysOptions {
  now?: Date;
  lockTtlMs?: number;
  workerId?: string;
  retryWindows?: RetryWindowConfig;
  autoDispatchPaused?: boolean;
}

export interface RetryFailedSurveysResult {
  retried: number;
  sent: number;
  failed: number;
  expired: number;
  skippedLocked: boolean;
}

export class SurveyRetryService {
  /**
   * Evaluates whether a failed survey is still within its category-specific retry validity window.
   * - `birthday`: only valid on the same Brazil calendar day (when `birthdaySameDay !== false`).
   * - `winback`: valid up to `winbackHours` (default 48h) from creation.
   * - `campaigns`: valid up to `campaignsHours` (default 48h) from creation.
   * - `nps`: keeps current rule (no extra cutoff unless `npsHours` is explicitly configured).
   */
  static checkCategoryRetryValidity(params: {
    survey: {
      dispatch_category?: string | null;
      created_at?: string | null;
      updated_at?: string | null;
      dispatch_date?: string | null;
    };
    now: Date;
    windows: Required<RetryWindowConfig>;
  }): { valid: boolean; reason?: string } {
    const { survey, now, windows } = params;
    const category = (survey.dispatch_category || "nps").toLowerCase();
    const todayStr = getBrazilDateString(now);

    if (category === "birthday") {
      if (windows.birthdaySameDay) {
        const originDateStr = survey.created_at
          ? getBrazilDateString(new Date(survey.created_at))
          : survey.dispatch_date
            ? survey.dispatch_date.slice(0, 10)
            : survey.updated_at
              ? getBrazilDateString(new Date(survey.updated_at))
              : todayStr;

        if (todayStr !== originDateStr) {
          return {
            valid: false,
            reason: `Reenvio encerrado: janela de validade de aniversário expirada (permitido apenas no mesmo dia do disparo: ${originDateStr}).`,
          };
        }
      }
      return { valid: true };
    }

    const originIso = survey.created_at || survey.updated_at;
    const originMs = originIso ? new Date(originIso).getTime() : now.getTime();
    const elapsedHours = (now.getTime() - originMs) / (3600 * 1000);

    if (category === "winback") {
      if (elapsedHours > windows.winbackHours) {
        return {
          valid: false,
          reason: `Reenvio encerrado: janela de validade de reativação (${windows.winbackHours}h) expirada.`,
        };
      }
      return { valid: true };
    }

    if (category === "campaigns") {
      if (elapsedHours > windows.campaignsHours) {
        return {
          valid: false,
          reason: `Reenvio encerrado: janela de validade de campanha pontual (${windows.campaignsHours}h) expirada.`,
        };
      }
      return { valid: true };
    }

    // Default: NPS
    if (
      typeof windows.npsHours === "number" &&
      windows.npsHours > 0 &&
      elapsedHours > windows.npsHours
    ) {
      return {
        valid: false,
        reason: `Reenvio encerrado: janela de validade de NPS (${windows.npsHours}h) expirada.`,
      };
    }

    return { valid: true };
  }

  /**
   * Acquires an atomic server-side lock on `app_settings` (`id = 1`) before running the retry job,
   * preventing two concurrent cron instances from executing `retryFailedSurveys` in parallel.
   */
  static async tryAcquireRetryJobLock(params: {
    now: Date;
    lockTtlMs: number;
    workerId: string;
  }): Promise<{
    acquired: boolean;
    settingsRow: Record<string, unknown> | null;
  }> {
    const { now, lockTtlMs, workerId } = params;
    const nowIso = now.toISOString();
    const lockUntilIso = new Date(now.getTime() + lockTtlMs).toISOString();

    const { data, error } = await supabaseAdmin
      .from("app_settings")
      .update({
        retry_locked_until: lockUntilIso,
        retry_locked_by: workerId,
      })
      .eq("id", 1)
      .or(`retry_locked_until.is.null,retry_locked_until.lt.${nowIso}`)
      .select("*")
      .maybeSingle();

    if (error) {
      if (
        error.code === "PGRST204" ||
        error.code === "42703" ||
        error.message?.includes("retry_locked_until")
      ) {
        const { data: fallbackSettings } = await supabaseAdmin
          .from("app_settings")
          .select("*")
          .eq("id", 1)
          .maybeSingle();
        return {
          acquired: true,
          settingsRow: (fallbackSettings as Record<string, unknown> | null) ?? null,
        };
      }
      console.warn(
        "[SurveyRetryService] Não foi possível adquirir trava do job de reenvio:",
        error.message,
      );
      return { acquired: false, settingsRow: null };
    }

    if (!data) {
      return { acquired: false, settingsRow: null };
    }

    return {
      acquired: true,
      settingsRow: data as Record<string, unknown>,
    };
  }

  static async releaseRetryJobLock(workerId: string): Promise<void> {
    await supabaseAdmin
      .from("app_settings")
      .update({
        retry_locked_until: null,
        retry_locked_by: null,
      })
      .eq("id", 1)
      .eq("retry_locked_by", workerId);
  }

  /**
   * Atomically reserves each failed survey before attempting to resend, enforces category-specific
   * retry validity windows, and uses the original category's template variables and rendered text.
   */
  static async retryFailedSurveys(
    currentEnv: string,
    retryIntervalHours: number,
    maxRetryAttempts: number,
    options?: RetryFailedSurveysOptions,
  ): Promise<RetryFailedSurveysResult> {
    const now = options?.now ?? new Date();
    const currentHourMin = getBrazilTimeString(now);
    const lockTtlMs = options?.lockTtlMs ?? DEFAULT_RETRY_LOCK_TTL_MS;
    const workerId = options?.workerId ?? `retry-${crypto.randomUUID()}`;

    const result: RetryFailedSurveysResult = {
      retried: 0,
      sent: 0,
      failed: 0,
      expired: 0,
      skippedLocked: false,
    };

    // Validação de Regra de Negócio: Somente em dias úteis e horário comercial (08:00 às 18:00)
    if (!isBusinessDay(now) || !isCommercialHour(currentHourMin)) {
      console.log(
        `[SurveyRetryService] Fora do horário comercial (08:00 às 18:00 em dias úteis). Reenvios automáticos em pausa.`,
      );
      return result;
    }

    const lockClaim = await SurveyRetryService.tryAcquireRetryJobLock({
      now,
      lockTtlMs,
      workerId,
    });

    if (!lockClaim.acquired) {
      console.log(
        "[SurveyRetryService] Outra execução de reenvio já está em andamento. Ignorando chamada paralela.",
      );
      result.skippedLocked = true;
      return result;
    }

    try {
      const settingsRow = lockClaim.settingsRow ?? {};
      const autoDispatchPaused =
        options?.autoDispatchPaused ??
        Boolean(settingsRow.auto_dispatch_paused);

      if (autoDispatchPaused) {
        console.log(
          "[SurveyRetryService] Envios automáticos pausados globalmente nas configurações.",
        );
        return result;
      }

      const windows: Required<RetryWindowConfig> = {
        birthdaySameDay:
          options?.retryWindows?.birthdaySameDay ??
          (typeof settingsRow.retry_window_birthday_same_day === "boolean"
            ? settingsRow.retry_window_birthday_same_day
            : true),
        winbackHours:
          options?.retryWindows?.winbackHours ??
          (typeof settingsRow.retry_window_winback_hours === "number"
            ? settingsRow.retry_window_winback_hours
            : 48),
        campaignsHours:
          options?.retryWindows?.campaignsHours ??
          (typeof settingsRow.retry_window_campaigns_hours === "number"
            ? settingsRow.retry_window_campaigns_hours
            : 48),
        npsHours: options?.retryWindows?.npsHours ?? null,
      };

      console.log(
        "[SurveyRetryService] Verificando pesquisas falhas para reenvio automático via WhatsApp...",
      );

      const intervalMs = retryIntervalHours * 3600 * 1000;
      const retryCutoff = new Date(now.getTime() - intervalMs).toISOString();

      const { data: failedSurveys, error: queryErr } = await supabaseAdmin
        .from("surveys")
        .select("*, message_templates(*)")
        .eq("status", "failed")
        .eq("environment", currentEnv)
        .lt("retry_count", maxRetryAttempts);

      if (queryErr) {
        console.error(
          "[SurveyRetryService] Erro ao consultar pesquisas com falha:",
          queryErr.message,
        );
        return result;
      }

      if (!failedSurveys || failedSurveys.length === 0) {
        console.log(
          "[SurveyRetryService] Nenhuma pesquisa elegível para reenvio no momento.",
        );
        return result;
      }

      const { getBusinessPartnerContact, pickPhone } =
        await import("@/integrations/sap/sap-client.server");
      const { validateAndFormatE164Mobile } = await import(
        "@/core/utils/phone.utils"
      );

      for (const survey of failedSurveys) {
        const previousAttempts = survey.retry_count || 0;
        const category = ((survey as { dispatch_category?: string | null })
          .dispatch_category || "nps") as
          | "nps"
          | "winback"
          | "birthday"
          | "campaigns";

        // 1. Check category retry validity window first (even before waiting for retryCutoff)
        const validity = SurveyRetryService.checkCategoryRetryValidity({
          survey: survey as {
            dispatch_category?: string | null;
            created_at?: string | null;
            updated_at?: string | null;
            dispatch_date?: string | null;
          },
          now,
          windows,
        });

        if (!validity.valid) {
          const { data: expiredRow } = await supabaseAdmin
            .from("surveys")
            .update({
              retry_count: maxRetryAttempts,
              updated_at: now.toISOString(),
              error_message: validity.reason,
            })
            .eq("id", survey.id)
            .eq("status", "failed")
            .eq("retry_count", previousAttempts)
            .select("id")
            .maybeSingle();

          if (expiredRow) {
            result.expired += 1;
          }
          continue;
        }

        // 2. Within validity window: check if retryIntervalHours has elapsed since last attempt
        if (survey.updated_at && survey.updated_at > retryCutoff) {
          continue;
        }

        const attempts = previousAttempts + 1;
        const reservationIso = now.toISOString();

        // 3. ATOMIC RESERVATION: transition status from 'failed' -> 'pending' matching current retry_count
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
          if (
            reserveErr.code === "23505" ||
            reserveErr.message.includes("duplicate")
          ) {
            await supabaseAdmin
              .from("surveys")
              .update({
                retry_count: maxRetryAttempts,
                updated_at: now.toISOString(),
                error_message:
                  "Reenvio cancelado: já existe uma pesquisa ativa para esta Nota Fiscal/agendamento e ambiente.",
              })
              .eq("id", survey.id)
              .eq("status", "failed");
            continue;
          }
          console.error(
            `[SurveyRetryService] Falha ao reservar pesquisa ${survey.id} para reenvio:`,
            reserveErr.message,
          );
          continue;
        }

        if (!reservedRow) {
          continue;
        }

        result.retried += 1;
        let lastError = "";
        let stopRetrying = false;

        // 4. Re-validate consent and official phone from SAP
        let bp: Awaited<ReturnType<typeof getBusinessPartnerContact>> = null;
        try {
          bp = await getBusinessPartnerContact(survey.card_code, true);
        } catch (bpErr) {
          lastError = `Falha ao validar parceiro no SAP: ${bpErr instanceof Error ? bpErr.message : String(bpErr)}`;
        }

        if (!bp) {
          lastError =
            lastError ||
            "Parceiro de negócios não confirmado no SAP (envio abortado).";
        } else {
          const consent = hasExplicitSurveyConsent(
            bp.U_RecebePesquisa,
            category,
          );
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
                phoneCheck.error ||
                "Cliente sem telefone celular / WhatsApp cadastrado no SAP.";
            } else {
              const officialPhone = phoneCheck.e164;
              const template = survey.message_templates;
              const baseUrl = getSafeBaseUrl();

              // Item 4: Build template variables according to the original dispatch category
              const isRelationship = category !== "nps";
              const formattedDate = isRelationship
                ? category === "winback" && survey.invoice_date
                  ? formatLocalizedDate(survey.invoice_date)
                  : formatLocalizedDate(
                      (survey as { dispatch_date?: string | null })
                        .dispatch_date || getBrazilDateString(now),
                    )
                : formatLocalizedDate(survey.invoice_date);

              const vars = buildTemplateVariables({
                contactName:
                  survey.contact_name || bp.ContactPerson || bp.CardName,
                cardName: survey.card_name || bp.CardName,
                docNum: isRelationship ? null : survey.sap_doc_num,
                formattedDate,
                salespersonName: isRelationship
                  ? null
                  : survey.salesperson_name,
                surveyId: survey.id,
                baseUrl,
              });

              const finalRenderedText = template?.body
                ? renderTemplate(template.body, vars)
                : survey.rendered_message;

              let sentMessageId: string | null = null;
              try {
                if (template?.zenvia_template_id) {
                  const res = await sendWhatsAppTemplate({
                    to: officialPhone,
                    templateId: template.zenvia_template_id,
                    fields: vars,
                  });
                  sentMessageId = res.id;
                } else if (template?.body && finalRenderedText) {
                  const res = await sendWhatsAppText({
                    to: officialPhone,
                    text: finalRenderedText,
                  });
                  sentMessageId = res.id;
                } else {
                  lastError =
                    "Modelo de mensagem ausente ou vazio para reenvio.";
                }
              } catch (wErr) {
                lastError = `Reenvio WhatsApp falhou: ${wErr instanceof Error ? wErr.message : String(wErr)}`;
              }

              // 5. Persist result
              if (sentMessageId) {
                const sentUpdatePayload = {
                  status: "sent",
                  phone: officialPhone,
                  rendered_message: finalRenderedText,
                  sent_at: now.toISOString(),
                  zenvia_message_id: sentMessageId,
                  retry_count: attempts,
                  updated_at: now.toISOString(),
                  error_message: null,
                };

                let { error: sentUpdateErr } = await supabaseAdmin
                  .from("surveys")
                  .update(sentUpdatePayload)
                  .eq("id", survey.id);

                if (sentUpdateErr) {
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
                result.sent += 1;
                continue;
              }
            }
          }
        }

        // 6. Send did not happen or failed: revert reserved row from 'pending' back to 'failed'
        const finalRetryCount = stopRetrying ? maxRetryAttempts : attempts;
        await supabaseAdmin
          .from("surveys")
          .update({
            status: "failed",
            retry_count: finalRetryCount,
            updated_at: now.toISOString(),
            error_message: stopRetrying
              ? lastError
              : `Tentativa ${attempts}/${maxRetryAttempts} falhou: ${lastError}`,
          })
          .eq("id", survey.id);
        result.failed += 1;
      }

      return result;
    } catch (err) {
      console.error("[SurveyRetryService] Erro ao processar reenvios:", err);
      return result;
    } finally {
      await SurveyRetryService.releaseRetryJobLock(workerId);
    }
  }
}
