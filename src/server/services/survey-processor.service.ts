import crypto from "node:crypto";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import {
  listClosedInvoices,
  listPurchaseOrders,
  getBusinessPartnerContact,
  pickPhone,
  hasExplicitSurveyConsent,
} from "@/integrations/sap/sap-client.server";
import {
  sendWhatsAppText,
  sendWhatsAppTemplate,
  renderTemplate,
  buildTemplateVariables,
} from "@/integrations/zenvia/zenvia.server";
import {
  getBrazilDateString,
  getBrazilTimeString,
  formatInvoiceDateUTC,
  formatLocalizedDate,
  resolveDateRange,
  isBusinessDay,
  isCommercialHour,
  type Granularity,
} from "@/core/utils/date.utils";
import { validateAndFormatE164Mobile } from "@/core/utils/phone.utils";
import {
  RelationshipProcessorService,
  type ScheduleExecutionSummary,
  type ScheduleExecutionExcludedCounts,
} from "./relationship-processor.service";
import { getNormalizedCategory, isTemplateActive } from "@/features/templates/types";

const DEFAULT_SCHEDULE_LOCK_TTL_MS = 10 * 60 * 1000; // 10 minutes

export interface ProcessSchedulesOptions {
  now?: Date;
  autoDispatchPaused?: boolean;
  maxDispatchesPerRun?: number | null;
  lockTtlMs?: number;
  workerId?: string;
}

export class SurveyProcessorService {
  /**
   * Attempts to atomically reserve a schedule in the database before processing.
   * Uses a conditional UPDATE matching `id`, `enabled = true`, and `(locked_until IS NULL OR locked_until < nowIso)`.
   * If a previous worker crashed, its lock expires after `lockTtlMs` and becomes eligible again.
   */
  static async tryAcquireScheduleLock(params: {
    scheduleId: string;
    now: Date;
    lockTtlMs: number;
    workerId: string;
  }): Promise<{
    acquired: boolean;
    lastRunAt: string | null;
  }> {
    const { scheduleId, now, lockTtlMs, workerId } = params;
    const nowIso = now.toISOString();
    const lockUntilIso = new Date(now.getTime() + lockTtlMs).toISOString();

    const { data, error } = await supabaseAdmin
      .from("schedules")
      .update({
        locked_until: lockUntilIso,
        locked_by: workerId,
      })
      .eq("id", scheduleId)
      .eq("enabled", true)
      .or(`locked_until.is.null,locked_until.lt.${nowIso}`)
      .select("id, last_run_at")
      .maybeSingle();

    if (error) {
      // Fallback only if the migration adding locked_until has not been run yet
      if (
        error.code === "PGRST204" ||
        error.code === "42703" ||
        error.message?.includes("locked_until")
      ) {
        return { acquired: true, lastRunAt: null };
      }
      console.warn(
        `[SurveyProcessorService] Não foi possível reservar agenda ${scheduleId}:`,
        error.message,
      );
      return { acquired: false, lastRunAt: null };
    }

    if (!data) {
      return { acquired: false, lastRunAt: null };
    }

    return {
      acquired: true,
      lastRunAt: (data as { last_run_at?: string | null }).last_run_at ?? null,
    };
  }

  /**
   * Releases the schedule lock and persists the execution result and summary.
   */
  static async finalizeScheduleExecution(params: {
    scheduleId: string;
    periodStr: string;
    now: Date;
    summary: ScheduleExecutionSummary;
    markRunCompleted: boolean;
  }): Promise<void> {
    const { scheduleId, periodStr, now, summary, markRunCompleted } = params;
    const statusText = summary.error
      ? `Erro: ${summary.error}`
      : `Enviados: ${summary.sent} | Falhas: ${summary.failed} | Elegíveis: ${summary.eligible} | Restantes: ${summary.remainingByLimit}`;

    const updatePayload: Record<string, unknown> = {
      locked_until: null,
      locked_by: null,
      last_run_status: statusText,
      last_execution_summary: summary,
    };

    if (markRunCompleted) {
      updatePayload.last_run_at = now.toISOString();
      if (periodStr === "rel:one_off" && summary.remainingByLimit === 0) {
        updatePayload.enabled = false;
      }
    }

    const res = await supabaseAdmin
      .from("schedules")
      .update(updatePayload as never)
      .eq("id", scheduleId);

    if (res.error) {
      // Fallback if new columns are not migrated yet
      const fallbackPayload: Record<string, unknown> = {
        last_run_status: statusText,
      };
      if (markRunCompleted) {
        fallbackPayload.last_run_at = now.toISOString();
        if (periodStr === "rel:one_off" && summary.remainingByLimit === 0) {
          fallbackPayload.enabled = false;
        }
      }
      await supabaseAdmin
        .from("schedules")
        .update(fallbackPayload as never)
        .eq("id", scheduleId);
    }

    // Persist execution summary in system_logs without any phone numbers (Item 7)
    try {
      await supabaseAdmin.from("system_logs").insert({
        level: summary.error ? "error" : "info",
        category: "schedule_execution",
        message: `Resumo da agenda "${summary.schedule}": ${statusText}`,
        details: JSON.stringify(summary),
      });
    } catch (logErr) {
      console.warn(
        "[SurveyProcessorService] Falha ao gravar resumo no log do sistema:",
        logErr,
      );
    }
  }

  /**
   * Processes all active scheduled survey routines (WhatsApp).
   */
  static async processSchedules(
    currentEnv: string,
    blockedSubgroups: string[],
    maxRetryAttempts: number,
    baseUrl: string,
    currentHourMin?: string,
    options?: ProcessSchedulesOptions,
  ): Promise<ScheduleExecutionSummary[]> {
    console.log(
      "[SurveyProcessorService] Processando rotinas de agendamento ativas (WhatsApp)...",
    );
    const now = options?.now ?? new Date();
    const effectiveHourMin = currentHourMin ?? getBrazilTimeString(now);
    const lockTtlMs = options?.lockTtlMs ?? DEFAULT_SCHEDULE_LOCK_TTL_MS;
    const workerId = options?.workerId ?? `worker-${crypto.randomUUID()}`;

    // 1. Somente em dias úteis (não disparam em finais de semana nem feriados nacionais)
    if (!isBusinessDay(now)) {
      console.log(
        `[SurveyProcessorService] Hoje (${getBrazilDateString(now)}) não é dia útil (final de semana ou feriado nacional). Agendamentos ignorados.`,
      );
      return [];
    }

    // 2. Somente em horário comercial (08:00 às 18:00)
    if (!isCommercialHour(effectiveHourMin)) {
      console.log(
        `[SurveyProcessorService] Horário atual (${effectiveHourMin}) fora do horário comercial (08:00 às 18:00). Agendamentos ignorados.`,
      );
      return [];
    }

    // 3. Verificar configurações globais (pausa geral e limite padrão por execução)
    let autoDispatchPaused = options?.autoDispatchPaused;
    let globalMaxDispatches = options?.maxDispatchesPerRun;

    if (autoDispatchPaused === undefined || globalMaxDispatches === undefined) {
      const { data: rawSettings } = await supabaseAdmin
        .from("app_settings")
        .select("*")
        .eq("id", 1)
        .maybeSingle();

      const settingsObj = (rawSettings ?? {}) as {
        auto_dispatch_paused?: boolean | null;
        max_dispatches_per_run?: number | null;
      };
      if (autoDispatchPaused === undefined) {
        autoDispatchPaused = Boolean(settingsObj.auto_dispatch_paused);
      }
      if (globalMaxDispatches === undefined) {
        globalMaxDispatches = settingsObj.max_dispatches_per_run ?? null;
      }
    }

    if (autoDispatchPaused) {
      console.log(
        "[SurveyProcessorService] Envios automáticos pausados globalmente nas configurações.",
      );
      return [];
    }

    const { data: schedules } = await supabaseAdmin
      .from("schedules")
      .select("*, message_templates(id, name, type, body, zenvia_template_id)")
      .eq("enabled", true);

    const summary: ScheduleExecutionSummary[] = [];

    const todayStr = getBrazilDateString(now);
    const [curYear, curMonth, curDay] = todayStr.split("-").map(Number);
    const curDateUTC = new Date(Date.UTC(curYear, curMonth - 1, curDay));
    const curDayOfWeek = curDateUTC.getUTCDay(); // 0 = Domingo, 1 = Segunda, ..., 5 = Sexta, 6 = Sábado

    for (const sch of schedules ?? []) {
      const runTime = (sch as { run_time?: string }).run_time || "09:00";

      // Se o horário configurado for fora do horário comercial, ignora
      if (!isCommercialHour(runTime)) {
        console.log(
          `[SurveyProcessorService] Agendamento "${sch.name}" possui horário não comercial (${runTime}). Ignorando.`,
        );
        continue;
      }

      const alreadyRunToday =
        sch.last_run_at &&
        (() => {
          const lastRun = new Date(sch.last_run_at);
          return getBrazilDateString(lastRun) === todayStr;
        })();

      if (effectiveHourMin < runTime || alreadyRunToday) {
        continue;
      }

      const periodStr = (sch.period as string) || "day";
      const isSupplierSchedule = periodStr.startsWith("supplier:");
      const effectivePeriod = isSupplierSchedule ? periodStr.slice("supplier:".length) : periodStr;
      const isRelationshipSchedule =
        !isSupplierSchedule &&
        (periodStr.startsWith("rel:") ||
          /\[(REATIVA|ANIVERS|PONTUAL)/i.test(sch.name || ""));

      if (!isRelationshipSchedule) {
        // Verificação para agendamentos da semana vigente ("week:1" a "week:5" ou "week")
        if (effectivePeriod.startsWith("week")) {
          let targetWeekday = 5; // Padrão: Sexta-feira
          if (effectivePeriod.includes(":")) {
            targetWeekday = parseInt(effectivePeriod.split(":")[1], 10);
          }
          if (curDayOfWeek !== targetWeekday) {
            continue;
          }
        }

        // Verificação para agendamentos do mês vigente ("month:1" a "month:31" ou "month")
        if (effectivePeriod.startsWith("month")) {
          let targetMonthDay = 20; // Padrão dia 20
          if (effectivePeriod.includes(":")) {
            targetMonthDay = parseInt(effectivePeriod.split(":")[1], 10);
          }
          if (curDay !== targetMonthDay) {
            continue;
          }
        }
      }

      // Item 2: Reserva atômica no banco antes de processar a agenda
      const lockClaim = await SurveyProcessorService.tryAcquireScheduleLock({
        scheduleId: sch.id,
        now,
        lockTtlMs,
        workerId,
      });

      if (!lockClaim.acquired) {
        console.log(
          `[SurveyProcessorService] Agenda "${sch.name}" já está reservada por outra instância em execução. Ignorando.`,
        );
        continue;
      }

      // Re-check last_run_at returned from atomic lock claim
      const freshLastRunAt = lockClaim.lastRunAt ?? sch.last_run_at;
      if (
        freshLastRunAt &&
        getBrazilDateString(new Date(freshLastRunAt)) === todayStr
      ) {
        await supabaseAdmin
          .from("schedules")
          .update({ locked_until: null, locked_by: null })
          .eq("id", sch.id);
        continue;
      }

      const scheduleCap =
        (sch as { max_dispatches_per_run?: number | null })
          .max_dispatches_per_run ??
        globalMaxDispatches ??
        null;
      const limitApplied =
        typeof scheduleCap === "number" && scheduleCap > 0
          ? scheduleCap
          : null;

      if (isRelationshipSchedule) {
        try {
          const relationshipResult =
            await RelationshipProcessorService.processSchedule(
              {
                ...(sch as unknown as Parameters<
                  typeof RelationshipProcessorService.processSchedule
                >[0]),
                last_run_at: freshLastRunAt,
              },
              currentEnv,
              baseUrl,
              {
                now,
                maxDispatchesPerRun: limitApplied,
              },
            );

          const markRunCompleted =
            !relationshipResult.error &&
            (relationshipResult.remainingByLimit === 0 ||
              relationshipResult.sent === 0);

          await SurveyProcessorService.finalizeScheduleExecution({
            scheduleId: sch.id,
            periodStr,
            now,
            summary: relationshipResult,
            markRunCompleted,
          });

          summary.push(relationshipResult);
        } catch (error) {
          const errSummary: ScheduleExecutionSummary = {
            scheduleId: sch.id,
            schedule: sch.name,
            executedAt: now.toISOString(),
            category: "campaigns",
            eligible: 0,
            sent: 0,
            failed: 0,
            alreadySent: 0,
            remainingByLimit: 0,
            limitApplied,
            excluded: {
              noConsent: 0,
              invalidPhone: 0,
              blockedSubgroup: 0,
              notFoundInSap: 0,
            },
            error: error instanceof Error ? error.message : String(error),
          };
          await SurveyProcessorService.finalizeScheduleExecution({
            scheduleId: sch.id,
            periodStr,
            now,
            summary: errSummary,
            markRunCompleted: false,
          });
          summary.push(errSummary);
        }
        continue;
      }

      console.log(
        `[SurveyProcessorService] Executando rotina agendada: "${sch.name}"...`,
      );

      const excluded: ScheduleExecutionExcludedCounts = {
        noConsent: 0,
        invalidPhone: 0,
        blockedSubgroup: 0,
        notFoundInSap: 0,
      };

      try {
        if (isSupplierSchedule) {
          const tpl = (
            sch as {
              message_templates?: {
                id: string;
                name: string;
                type?: string | null;
                body: string;
                zenvia_template_id?: string | null;
              } | null;
            }
          ).message_templates;

          if (!tpl) {
            throw new Error("Agendamento de NPS Fornecedor sem modelo vinculado.");
          }

          let gran: Granularity = "day";
          let refDate = todayStr;
          if (effectivePeriod === "yesterday") {
            const yest = new Date(now.getTime() - 24 * 60 * 60 * 1000);
            refDate = getBrazilDateString(yest);
            gran = "day";
          } else if (effectivePeriod.startsWith("week")) {
            gran = "week";
          } else if (effectivePeriod.startsWith("month")) {
            gran = "month";
          }
          const range = resolveDateRange(gran, refDate);
          const closedOrders = await listPurchaseOrders({
            from: range.from,
            to: range.to,
            includeOpen: false,
          });

          const docEntries = closedOrders.map((o) => o.DocEntry);
          const alreadySentSet = new Set<number>();
          if (docEntries.length > 0) {
            const { data: existingRows } = await supabaseAdmin
              .from("surveys")
              .select("sap_doc_entry")
              .in("sap_doc_entry", docEntries)
              .eq("environment", currentEnv)
              .eq("dispatch_category", "nps_supplier")
              .in("status", ["pending", "sent", "answered"]);
            for (const r of existingRows ?? []) {
              if (r.sap_doc_entry != null) alreadySentSet.add(r.sap_doc_entry);
            }
          }

          let sEligible = 0;
          let sSent = 0;
          let sFailed = 0;
          let sAlready = 0;
          let sRemaining = 0;

          for (const po of closedOrders) {
            if (alreadySentSet.has(po.DocEntry)) {
              sAlready += 1;
              continue;
            }
            const bp = await getBusinessPartnerContact(po.CardCode);
            const phoneCheck = validateAndFormatE164Mobile(pickPhone(bp));
            if (!phoneCheck.valid || !phoneCheck.e164) {
              excluded.invalidPhone += 1;
              continue;
            }
            sEligible += 1;
            if (limitApplied !== null && sSent >= limitApplied) {
              sRemaining += 1;
              continue;
            }

            const contactName = bp?.ContactPerson || bp?.CardName || po.CardName;
            const vars = buildTemplateVariables({
              contactName,
              cardName: po.CardName,
              docNum: po.DocNum,
              formattedDate: formatLocalizedDate(po.DocDate),
              baseUrl,
            });
            const rendered = renderTemplate(tpl.body, vars);

            const insPayload: Record<string, unknown> = {
              sap_doc_entry: po.DocEntry,
              sap_doc_num: po.DocNum,
              card_code: po.CardCode,
              card_name: po.CardName,
              contact_name: contactName,
              phone: phoneCheck.e164,
              invoice_date: formatInvoiceDateUTC(po.DocDate),
              invoice_total: Number(po.DocTotal || 0),
              bpl_id: po.BPL_IDAssignedToInvoice ?? 1,
              bpl_name: po.BPLName ?? null,
              template_id: tpl.id,
              rendered_message: rendered,
              status: "pending",
              environment: currentEnv,
              dispatch_category: "nps_supplier",
              audience_type: "supplier",
              dispatch_date: todayStr,
              schedule_id: sch.id,
            };

            let ins = await supabaseAdmin
              .from("surveys")
              .insert(insPayload as never)
              .select("id")
              .single();
            for (let attempt = 0; attempt < 2 && ins.error; attempt += 1) {
              const msg = ins.error.message ?? "";
              if (
                ins.error.code === "PGRST204" ||
                ins.error.code === "42703" ||
                msg.includes("audience_type")
              ) {
                delete insPayload.audience_type;
              } else if (
                ins.error.code === "23514" ||
                msg.includes("surveys_dispatch_category_check")
              ) {
                insPayload.dispatch_category = "nps";
              } else {
                break;
              }
              ins = await supabaseAdmin
                .from("surveys")
                .insert(insPayload as never)
                .select("id")
                .single();
            }
            if (ins.error || !ins.data) {
              sFailed += 1;
              continue;
            }

            try {
              const sendRes = tpl.zenvia_template_id
                ? await sendWhatsAppTemplate({
                    to: phoneCheck.e164,
                    templateId: tpl.zenvia_template_id,
                    fields: vars,
                  })
                : await sendWhatsAppText({
                    to: phoneCheck.e164,
                    text: rendered,
                  });
              await supabaseAdmin
                .from("surveys")
                .update({
                  status: "sent",
                  zenvia_message_id: sendRes.id,
                  sent_at: new Date().toISOString(),
                })
                .eq("id", ins.data.id);
              sSent += 1;
            } catch (sendErr: unknown) {
              const errMsg = sendErr instanceof Error ? sendErr.message : String(sendErr);
              await supabaseAdmin
                .from("surveys")
                .update({ status: "failed", error_message: errMsg })
                .eq("id", ins.data.id);
              sFailed += 1;
            }
          }

          const supSummary: ScheduleExecutionSummary = {
            scheduleId: sch.id,
            schedule: sch.name,
            executedAt: now.toISOString(),
            category: "nps",
            eligible: sEligible,
            sent: sSent,
            failed: sFailed,
            alreadySent: sAlready,
            remainingByLimit: sRemaining,
            limitApplied,
            excluded,
          };
          await SurveyProcessorService.finalizeScheduleExecution({
            scheduleId: sch.id,
            periodStr,
            now,
            summary: supSummary,
            markRunCompleted: sRemaining === 0 || sSent === 0,
          });
          summary.push(supSummary);
          continue;
        }

        const tpl = (
          sch as {
            message_templates?: {
              id: string;
              name: string;
              type?: string | null;
              body: string;
              zenvia_template_id?: string | null;
            } | null;
          }
        ).message_templates;

        if (
          !tpl ||
          !isTemplateActive(tpl) ||
          getNormalizedCategory(tpl.type, tpl.name) !== "inicial"
        ) {
          const tplErrSummary: ScheduleExecutionSummary = {
            scheduleId: sch.id,
            schedule: sch.name,
            executedAt: now.toISOString(),
            category: "nps",
            eligible: 0,
            sent: 0,
            failed: 0,
            alreadySent: 0,
            remainingByLimit: 0,
            limitApplied,
            excluded,
            error:
              "Modelo NPS ausente, inativo ou incompatível com este agendamento",
          };
          await SurveyProcessorService.finalizeScheduleExecution({
            scheduleId: sch.id,
            periodStr,
            now,
            summary: tplErrSummary,
            markRunCompleted: false,
          });
          summary.push(tplErrSummary);
          continue;
        }

        const { from, to } = resolveDateRange(
          periodStr as Granularity,
          todayStr,
        );
        const invoices = await listClosedInvoices({ from, to });

        // Item 6: Predictable ordering by CardCode ascending, then DocEntry ascending
        const sortedInvoices = [...invoices].sort((a, b) => {
          const cmp = (a.CardCode || "").localeCompare(b.CardCode || "");
          return cmp !== 0 ? cmp : (a.DocEntry || 0) - (b.DocEntry || 0);
        });

        type EligibleNpsItem = {
          inv: (typeof sortedInvoices)[number];
          bp: NonNullable<Awaited<ReturnType<typeof getBusinessPartnerContact>>>;
          phone: string;
          docIdent: number;
          bplName: string | null;
        };

        const readyToSend: EligibleNpsItem[] = [];
        let alreadySent = 0;
        let failed = 0;

        for (const inv of sortedInvoices) {
          const docIdent = inv.SequenceSerial ?? inv.DocNum;

          // 1. Prevenção de Duplicadas (Controle de Status no Supabase)
          const { data: existing } = await supabaseAdmin
            .from("surveys")
            .select("id")
            .eq("sap_doc_entry", inv.DocEntry)
            .eq("environment", currentEnv)
            .in("status", ["sent", "sent_email", "answered", "pending"])
            .limit(1);

          if (existing && existing.length > 0) {
            alreadySent += 1;
            continue;
          }

          // 2. Buscar informações do Parceiro de Negócios (fail-closed se SAP indisponível)
          const bp = await getBusinessPartnerContact(inv.CardCode, true).catch(
            () => null,
          );
          if (!bp) {
            console.warn(
              `[SurveyProcessorService] Parceiro ${inv.CardCode} não confirmado no SAP. Ignorando NFe ${docIdent}.`,
            );
            excluded.notFoundInSap += 1;
            continue;
          }

          // 3. Regras de Subgrupos Bloqueados
          const bpSubgroup = bp?.U_Subgrupo?.trim() || "";
          const bpGroupCode =
            bp?.GroupCode !== undefined && bp?.GroupCode !== null
              ? String(bp.GroupCode).trim()
              : "";
          const isBlocked = blockedSubgroups.some((b: string) => {
            const parts = b.split(":");
            if (parts.length < 2) return false;
            const gCode = parts[0].trim();
            const subName = parts[1].trim();
            return (
              gCode === bpGroupCode &&
              subName.toLowerCase() === bpSubgroup.toLowerCase()
            );
          });

          if (isBlocked) {
            excluded.blockedSubgroup += 1;
            continue;
          }

          // 4. Regra de Consentimento (concentrada em hasExplicitSurveyConsent)
          const consent = hasExplicitSurveyConsent(bp.U_RecebePesquisa, "nps");
          if (!consent.allowed) {
            excluded.noConsent += 1;
            continue;
          }

          const bplName =
            inv.BPLName ||
            (inv.BPL_IDAssignedToInvoice
              ? `Filial ${inv.BPL_IDAssignedToInvoice}`
              : null);

          // 5. Sanitização e Validação Estrita do Telefone Celular (E.164 Brasil)
          const rawPhone = pickPhone(bp);
          const phoneValidation = validateAndFormatE164Mobile(rawPhone);

          if (!phoneValidation.valid || !phoneValidation.e164) {
            excluded.invalidPhone += 1;
            continue;
          }

          readyToSend.push({
            inv,
            bp,
            phone: phoneValidation.e164,
            docIdent,
            bplName,
          });
        }

        const eligible = readyToSend.length;
        const batchToProcess =
          limitApplied !== null
            ? readyToSend.slice(0, limitApplied)
            : readyToSend;
        const remainingByLimit = Math.max(
          0,
          eligible - batchToProcess.length,
        );

        let sent = 0;

        for (const item of batchToProcess) {
          const { inv, bp, phone, docIdent, bplName } = item;

          const templateVars = buildTemplateVariables({
            contactName: bp?.ContactPerson,
            cardName: inv.CardName,
            docNum: docIdent,
            formattedDate: formatLocalizedDate(inv.DocDate),
            salespersonName: inv.SalesPerson?.SalesEmployeeName,
          });

          const rendered = renderTemplate(tpl.body, templateVars);

          const surveyPayload: Record<string, unknown> = {
            sap_doc_entry: inv.DocEntry,
            sap_doc_num: docIdent,
            card_code: inv.CardCode,
            card_name: inv.CardName,
            contact_name: templateVars.nome,
            phone,
            invoice_date: formatInvoiceDateUTC(inv.DocDate),
            invoice_total: Number(inv.DocTotal ?? 0),
            template_id: (sch as { template_id?: string }).template_id || null,
            rendered_message: rendered,
            status: "pending",
            dispatch_category: "nps",
            schedule_id: sch.id,
            dispatch_date: todayStr,
            salesperson_name: inv.SalesPerson?.SalesEmployeeName ?? null,
            bpl_name: bplName ?? null,
            bpl_id: (inv.BPL_IDAssignedToInvoice as number) ?? null,
            environment: currentEnv,
          };

          let { data: row, error: rErr } = await supabaseAdmin
            .from("surveys")
            .insert(surveyPayload as any)
            .select("id")
            .single();

          if (rErr && rErr.code === "PGRST204") {
            delete surveyPayload.bpl_name;
            delete surveyPayload.bpl_id;
            const retryInsert = await supabaseAdmin
              .from("surveys")
              .insert(surveyPayload as any)
              .select("id")
              .single();
            row = retryInsert.data;
            rErr = retryInsert.error;
          }

          if (rErr?.code === "23505") {
            alreadySent += 1;
            continue;
          }

          if (rErr || !row) {
            console.error(
              "[SurveyProcessorService] Erro ao criar registro de pesquisa:",
              rErr,
            );
            failed += 1;
            continue;
          }

          const zenviaFields = buildTemplateVariables({
            contactName: bp?.ContactPerson,
            cardName: inv.CardName,
            docNum: docIdent,
            formattedDate: formatLocalizedDate(inv.DocDate),
            salespersonName: inv.SalesPerson?.SalesEmployeeName,
            surveyId: row.id,
            baseUrl,
          });

          // Item 9: Always compute the final rendered message with filled variables
          const finalRendered = renderTemplate(tpl.body, zenviaFields);
          let sentMessageId: string | null = null;

          try {
            if (tpl.zenvia_template_id) {
              const res = await sendWhatsAppTemplate({
                to: phone,
                templateId: tpl.zenvia_template_id,
                fields: zenviaFields,
              });
              sentMessageId = res.id;
            } else {
              const res = await sendWhatsAppText({
                to: phone,
                text: finalRendered,
              });
              sentMessageId = res.id;
            }
          } catch (wErr) {
            console.warn(
              `[SurveyProcessorService] WhatsApp falhou para NF ${docIdent}:`,
              wErr,
            );
            const { error: failUpdErr } = await supabaseAdmin
              .from("surveys")
              .update({
                status: "failed",
                rendered_message: finalRendered,
                error_message:
                  wErr instanceof Error ? wErr.message : String(wErr),
              })
              .eq("id", row.id);
            if (failUpdErr) {
              console.error(
                `[SurveyProcessorService] Erro ao registrar falha da pesquisa ${row.id}:`,
                failUpdErr.message,
              );
            }
            failed += 1;
            continue;
          }

          if (sentMessageId) {
            const sentPayload = {
              status: "sent",
              rendered_message: finalRendered,
              sent_at: now.toISOString(),
              zenvia_message_id: sentMessageId,
              error_message: null,
            };

            let { error: sentUpdErr } = await supabaseAdmin
              .from("surveys")
              .update(sentPayload)
              .eq("id", row.id);

            if (sentUpdErr) {
              const retryUpd = await supabaseAdmin
                .from("surveys")
                .update(sentPayload)
                .eq("id", row.id);
              sentUpdErr = retryUpd.error;

              if (sentUpdErr) {
                console.error(
                  `[CRITICAL][SurveyProcessorService] Pesquisa ${row.id} enviada na Zenvia (${sentMessageId}), mas update para 'sent' falhou. Mantida como 'pending' para evitar reenvio duplicado:`,
                  sentUpdErr.message,
                );
              }
            }
            sent += 1;
          }
        }

        const npsSummary: ScheduleExecutionSummary = {
          scheduleId: sch.id,
          schedule: sch.name,
          executedAt: now.toISOString(),
          category: "nps",
          eligible,
          sent,
          failed,
          alreadySent,
          remainingByLimit,
          limitApplied,
          excluded,
        };

        const markRunCompleted = remainingByLimit === 0 || sent === 0;
        await SurveyProcessorService.finalizeScheduleExecution({
          scheduleId: sch.id,
          periodStr,
          now,
          summary: npsSummary,
          markRunCompleted,
        });

        summary.push(npsSummary);
      } catch (err) {
        console.error(
          `[SurveyProcessorService] Erro ao processar agendamento "${sch.name}":`,
          err,
        );
        const errSummary: ScheduleExecutionSummary = {
          scheduleId: sch.id,
          schedule: sch.name,
          executedAt: now.toISOString(),
          category: "nps",
          eligible: 0,
          sent: 0,
          failed: 0,
          alreadySent: 0,
          remainingByLimit: 0,
          limitApplied,
          excluded,
          error: err instanceof Error ? err.message : String(err),
        };
        await SurveyProcessorService.finalizeScheduleExecution({
          scheduleId: sch.id,
          periodStr,
          now,
          summary: errSummary,
          markRunCompleted: false,
        });
        summary.push(errSummary);
      }
    }

    return summary;
  }
}
