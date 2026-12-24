import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { z } from "zod";
import { requireSupabaseAuth, assertRoles } from "@/integrations/supabase/auth-middleware";
import {
  sendWhatsAppText,
  sendWhatsAppTemplate,
  renderTemplate,
  buildTemplateVariables,
} from "@/integrations/zenvia/zenvia.server";
import { normalizePhone, validateAndFormatE164Mobile } from "@/core/utils/phone.utils";
import {
  isBusinessDay,
  isCommercialHour,
  getBrazilTimeString,
  getBrazilDateString,
  formatLocalizedDate,
  formatInvoiceDateUTC,
} from "@/core/utils/date.utils";
import { getSafeBaseUrl } from "@/core/config/env.server";
import {
  getNormalizedCategory,
  getTemplateAudience,
  isTemplateActive,
} from "@/features/templates/types";

// In-flight concurrency lock to prevent overlapping dispatches per user (Item 20)
const activeDispatchers = new Set<string>();

const PG_UUID_REGEX =
  /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
const pgUuid = (msg = "ID inválido") => z.string().regex(PG_UUID_REGEX, msg);

const SendSchema = z.object({
  templateId: pgUuid("Template ID inválido"),
  sales: z
    .array(
      z.object({
        docEntry: z.number().int().positive(),
        docNum: z.number().optional(),
        docDate: z.string().optional(),
        cardCode: z.string().optional(),
        cardName: z.string().optional(),
        docTotal: z.number().optional(),
        phone: z.string().nullable().optional(),
        contactName: z.string().nullable().optional(),
        salespersonName: z.string().nullable().optional(),
        bplId: z.number().nullable().optional(),
        bplName: z.string().nullable().optional(),
        recebePesquisa: z.union([z.string(), z.number()]).nullable().optional(),
      }),
    )
    .min(1, "Selecione pelo menos uma venda para enviar.")
    .max(200, "Limite de 200 vendas por lote."),
});

const SendSupplierSchema = z.object({
  templateId: pgUuid("Template ID inválido"),
  orders: z
    .array(
      z.object({
        docEntry: z.number().int().positive(),
        docNum: z.number().optional(),
        docDate: z.string().optional(),
        cardCode: z.string().optional(),
        cardName: z.string().optional(),
        docTotal: z.number().optional(),
        phone: z.string().nullable().optional(),
        contactName: z.string().nullable().optional(),
        bplId: z.number().nullable().optional(),
        bplName: z.string().nullable().optional(),
      }),
    )
    .min(1, "Selecione ao menos um pedido de compra")
    .max(50, "Limite de 50 pedidos por lote manual"),
});

export const sendSupplierSurveys = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((input: unknown) => SendSupplierSchema.parse(input))
  .handler(async ({ data, context }) => {
    await assertRoles(context, ["admin", "operador"]);
    const { userId } = context;

    const { checkSharedRateLimit } = await import("@/core/security/rate-limiter");
    if (!(await checkSharedRateLimit(`user_send_supplier_${userId}`, 10, 5 * 60 * 1000))) {
      throw new Error("Limite de disparos atingido para este operador. Aguarde alguns minutos.");
    }

    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const {
      getPurchaseOrderByDocEntry,
      getBusinessPartnerContact,
      pickPhone,
      pickEmail,
    } = await import("@/integrations/sap/sap-client.server");

    const now = new Date();
    const currentHourMin = getBrazilTimeString(now);
    if (!isBusinessDay(now)) {
      throw new Error(
        `Disparos permitidos apenas em dias úteis. Data atual: ${getBrazilDateString(now)}.`,
      );
    }
    if (!isCommercialHour(currentHourMin)) {
      throw new Error(
        `Disparos permitidos apenas em horário comercial (08:00 às 18:00). Horário atual: ${currentHourMin}.`,
      );
    }

    const { data: template, error: tErr } = await supabaseAdmin
      .from("message_templates")
      .select("id, name, type, body, zenvia_template_id")
      .eq("id", data.templateId)
      .maybeSingle();
    if (tErr || !template) throw new Error("Modelo de mensagem não encontrado.");
    if (
      !isTemplateActive(template) ||
      getTemplateAudience(template) !== "supplier" ||
      getNormalizedCategory(template.type, template.name) !== "inicial"
    ) {
      throw new Error("O envio exige um modelo ativo de Pesquisa Inicial de NPS Fornecedor.");
    }

    const { data: settings } = await supabaseAdmin
      .from("app_settings")
      .select("current_environment")
      .eq("id", 1)
      .maybeSingle();
    const currentEnv = settings?.current_environment || "test";

    const req = getRequest();
    const baseUrl = getSafeBaseUrl(req);

    const results: Array<{
      docEntry: number;
      docNum: number;
      ok: boolean;
      status: "sent" | "failed" | "already_sent" | "opt_out";
      error?: string;
    }> = [];

    for (const orderInput of data.orders) {
      const po = await getPurchaseOrderByDocEntry(orderInput.docEntry);
      if (!po) {
        results.push({
          docEntry: orderInput.docEntry,
          docNum: orderInput.docNum || orderInput.docEntry,
          ok: false,
          status: "failed",
          error: "Pedido de compra não localizado no SAP.",
        });
        continue;
      }
      if (po.DocumentStatus !== "bost_Close" || po.Cancelled === "tYES") {
        results.push({
          docEntry: po.DocEntry,
          docNum: po.DocNum,
          ok: false,
          status: "failed",
          error: "Pedido ainda está aberto ou cancelado no SAP (aguarde recebimento/conclusão).",
        });
        continue;
      }

      const { data: existing } = await supabaseAdmin
        .from("surveys")
        .select("id, status")
        .eq("sap_doc_entry", po.DocEntry)
        .eq("environment", currentEnv)
        .eq("dispatch_category", "nps_supplier")
        .in("status", ["pending", "sent", "answered"])
        .maybeSingle();

      if (existing) {
        results.push({
          docEntry: po.DocEntry,
          docNum: po.DocNum,
          ok: true,
          status: "already_sent",
        });
        continue;
      }

      const bp = await getBusinessPartnerContact(po.CardCode, true);
      const rawPhone = pickPhone(bp) || orderInput.phone || null;
      const phoneCheck = validateAndFormatE164Mobile(rawPhone);
      if (!phoneCheck.valid || !phoneCheck.e164) {
        results.push({
          docEntry: po.DocEntry,
          docNum: po.DocNum,
          ok: false,
          status: "failed",
          error: phoneCheck.error || "Telefone do fornecedor inválido.",
        });
        continue;
      }

      const contactName = bp?.ContactPerson || bp?.CardName || orderInput.contactName || po.CardName;
      const formattedDate = formatLocalizedDate(po.DocDate);
      const vars = buildTemplateVariables({
        contactName,
        cardName: po.CardName,
        docNum: po.DocNum,
        formattedDate,
        baseUrl,
      });
      const rendered = renderTemplate(template.body, vars);

      const insertPayload: Record<string, unknown> = {
        sap_doc_entry: po.DocEntry,
        sap_doc_num: po.DocNum,
        card_code: po.CardCode,
        card_name: po.CardName,
        contact_name: contactName,
        phone: phoneCheck.e164,
        email: pickEmail(bp),
        invoice_date: formatInvoiceDateUTC(po.DocDate),
        invoice_total: Number(po.DocTotal || 0),
        bpl_id: po.BPL_IDAssignedToInvoice ?? orderInput.bplId ?? 1,
        bpl_name: po.BPLName ?? orderInput.bplName ?? null,
        template_id: template.id,
        rendered_message: rendered,
        created_by: userId,
        status: "pending",
        environment: currentEnv,
        dispatch_category: "nps_supplier",
        audience_type: "supplier",
        dispatch_date: getBrazilDateString(now),
      };

      let ins = await supabaseAdmin
        .from("surveys")
        .insert(insertPayload as never)
        .select("id")
        .single();

      for (let attempt = 0; attempt < 2 && ins.error; attempt += 1) {
        const msg = ins.error.message ?? "";
        if (
          ins.error.code === "PGRST204" ||
          ins.error.code === "42703" ||
          msg.includes("audience_type")
        ) {
          delete insertPayload.audience_type;
        } else if (
          ins.error.code === "23514" ||
          msg.includes("surveys_dispatch_category_check")
        ) {
          insertPayload.dispatch_category = "nps";
        } else {
          break;
        }
        ins = await supabaseAdmin
          .from("surveys")
          .insert(insertPayload as never)
          .select("id")
          .single();
      }

      if (ins.error || !ins.data) {
        results.push({
          docEntry: po.DocEntry,
          docNum: po.DocNum,
          ok: false,
          status: "failed",
          error: ins.error?.message || "Erro ao registrar pesquisa de fornecedor.",
        });
        continue;
      }

      try {
        const sendRes = template.zenvia_template_id
          ? await sendWhatsAppTemplate({
              to: phoneCheck.e164,
              templateId: template.zenvia_template_id,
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
            error_message: null,
          })
          .eq("id", ins.data.id);

        results.push({
          docEntry: po.DocEntry,
          docNum: po.DocNum,
          ok: true,
          status: "sent",
        });
      } catch (sendErr: unknown) {
        const errMsg = sendErr instanceof Error ? sendErr.message : String(sendErr);
        await supabaseAdmin
          .from("surveys")
          .update({ status: "failed", error_message: errMsg })
          .eq("id", ins.data.id);

        results.push({
          docEntry: po.DocEntry,
          docNum: po.DocNum,
          ok: false,
          status: "failed",
          error: errMsg,
        });
      }
    }

    return results;
  });

export const sendSurveys = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((input: unknown) => SendSchema.parse(input))
  .handler(async ({ data, context }) => {
    await assertRoles(context, ["admin", "operador"]);
    const { userId } = context;

    // Rate limiting per user: maximum 10 dispatches every 5 minutes (Item 20)
    const { checkSharedRateLimit } = await import("@/core/security/rate-limiter");
    if (!(await checkSharedRateLimit(`user_send_limit_${userId}`, 10, 5 * 60 * 1000))) {
      throw new Error("Limite de disparos atingido para este operador. Aguarde alguns minutos.");
    }

    // Concurrency lock (Item 20)
    if (activeDispatchers.has(userId)) {
      throw new Error("Já existe um lote de disparos em andamento para a sua conta. Aguarde a finalização.");
    }
    activeDispatchers.add(userId);

    try {
      const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
      const {
        getInvoiceByDocEntry,
        validateSapInvoiceEligibility,
        fetchReturnedInvoiceDocEntries,
        getSalesPersonsMap,
        getBusinessPartnerContact,
        pickPhone,
        pickEmail,
      } = await import("@/integrations/sap/sap-client.server");

      // Validação de Regra de Negócio: Dias Úteis e Horário Comercial (08:00 às 18:00) para todas as ocasiões
      const now = new Date();
      const currentHourMin = getBrazilTimeString(now);

      if (!isBusinessDay(now)) {
        throw new Error(
          `Disparos de pesquisas permitidos apenas em dias úteis (Segunda a Sexta-feira, exceto feriados nacionais). Data atual: ${getBrazilDateString(now)}.`,
        );
      }

      if (!isCommercialHour(currentHourMin)) {
        throw new Error(
          `Disparos de pesquisas permitidos apenas em horário comercial (08:00 às 18:00). Horário atual em Belém: ${currentHourMin}.`,
        );
      }

      const { data: template, error: tErr } = await supabaseAdmin
        .from("message_templates")
        .select("id, name, type, body, zenvia_template_id")
        .eq("id", data.templateId)
        .maybeSingle();
      if (tErr || !template) throw new Error("Modelo de mensagem não encontrado.");
      if (!isTemplateActive(template) || getNormalizedCategory(template.type, template.name) !== "inicial") {
        throw new Error("O envio de NPS exige um modelo ativo da categoria Pesquisa Inicial.");
      }

      const { data: settings } = await supabaseAdmin
        .from("app_settings")
        .select("current_environment")
        .eq("id", 1)
        .maybeSingle();
      const currentEnv = settings?.current_environment || "test";

      const baseUrl = getSafeBaseUrl(getRequest());

      // Limita a busca de devoluções (CreditNotes) à menor data das NFs do lote para evitar timeout no SAP
      const validSaleDates = data.sales
        .map((s) => formatInvoiceDateUTC(s.docDate))
        .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d))
        .sort();
      const creditNotesFromDate = validSaleDates[0] || undefined;

      // Carregar devoluções (CreditNotes) e mapa de vendedores oficiais do SAP
      const [returnedDocEntries, salesPersonsMap] = await Promise.all([
        fetchReturnedInvoiceDocEntries(creditNotesFromDate),
        getSalesPersonsMap(),
      ]);

      const results: Array<{
        docEntry: number;
        docNum: number;
        ok: boolean;
        status: "sent" | "failed" | "already_sent" | "opt_out";
        error?: string;
      }> = [];

      for (const sale of data.sales) {
        // 1. Prevenção de Duplicadas (Checar se já foi enviado ou está em processamento no ambiente atual)
        const { data: existing } = await supabaseAdmin
          .from("surveys")
          .select("id, status")
          .eq("sap_doc_entry", sale.docEntry)
          .eq("environment", currentEnv)
          .in("status", ["sent", "sent_email", "answered", "pending"])
          .limit(1);

        if (existing && existing.length > 0) {
          results.push({
            docEntry: sale.docEntry,
            docNum: sale.docNum ?? sale.docEntry,
            ok: false,
            status: "already_sent",
            error: "Pesquisa já foi enviada anteriormente para esta Nota Fiscal neste ambiente.",
          });
          continue;
        }

        // 2. Validação Oficial Fail-Closed no SAP (Item 5: nunca confiar nos dados do navegador)
        let sapInv: Awaited<ReturnType<typeof getInvoiceByDocEntry>> = null;
        try {
          sapInv = await getInvoiceByDocEntry(sale.docEntry);
        } catch (sapErr) {
          console.error(`[sendSurveys] Erro ao consultar DocEntry ${sale.docEntry} no SAP:`, sapErr);
          sapInv = null;
        }

        if (!sapInv) {
          results.push({
            docEntry: sale.docEntry,
            docNum: sale.docNum ?? sale.docEntry,
            ok: false,
            status: "failed",
            error: "Nota Fiscal não localizada ou não confirmada no SAP Service Layer (envio abortado).",
          });
          continue;
        }

        const docNum = sapInv.SequenceSerial ?? sapInv.DocNum;

        const eligibility = validateSapInvoiceEligibility(sapInv);
        if (!eligibility.valid) {
          results.push({
            docEntry: sale.docEntry,
            docNum,
            ok: false,
            status: "failed",
            error: eligibility.reason || "Nota Fiscal inelegível para envio de pesquisa no SAP.",
          });
          continue;
        }

        if (returnedDocEntries.has(sapInv.DocEntry)) {
          results.push({
            docEntry: sale.docEntry,
            docNum,
            ok: false,
            status: "failed",
            error: "Nota Fiscal possui devolução (Nota de Crédito) registrada no SAP.",
          });
          continue;
        }

        const cardCode = sapInv.CardCode;
        const cardName = sapInv.CardName || "";
        const docDate = formatInvoiceDateUTC(sapInv.DocDate);
        const docTotal = Number(sapInv.DocTotal ?? 0);
        const bplId = (sapInv.BPL_IDAssignedToInvoice as number) ?? null;
        const bplName = sapInv.BPLName || null;
        const salespersonName =
          (typeof sapInv.SalesPersonCode === "number"
            ? salesPersonsMap.get(sapInv.SalesPersonCode)
            : undefined) ?? null;

        let bp: Awaited<ReturnType<typeof getBusinessPartnerContact>> = null;
        try {
          bp = await getBusinessPartnerContact(cardCode, true);
        } catch (bpErr) {
          console.error(`[sendSurveys] Erro ao consultar Parceiro ${cardCode} no SAP:`, bpErr);
          bp = null;
        }

        if (!bp) {
          results.push({
            docEntry: sale.docEntry,
            docNum,
            ok: false,
            status: "failed",
            error: "Parceiro de negócios não confirmado no SAP. Impossível validar opt-out e contato oficial.",
          });
          continue;
        }

        // Verificação estrita de Consentimento na fonte oficial (Regra Provisória do Piloto: bloqueia vazio, nulo ou "0")
        const { hasExplicitSurveyConsent } = await import("@/integrations/sap/sap-client.server");
        const consent = hasExplicitSurveyConsent(bp.U_RecebePesquisa);
        if (!consent.allowed) {
          results.push({
            docEntry: sale.docEntry,
            docNum,
            ok: false,
            status: "opt_out",
            error:
              consent.reason ||
              "Envio bloqueado: cliente sem consentimento explícito (U_RecebePesquisa) no SAP.",
          });
          continue;
        }

        // Usar exclusivamente telefone, e-mail e contato oficiais do SAP
        const candidatePhone = pickPhone(bp);
        const candidateEmail = pickEmail(bp);
        const candidateContact = bp.ContactPerson ?? bp.CardName ?? cardName;

        // 3. Sanitização e Validação Estrita do Telefone Celular (E.164 Brasil)
        const phoneValidation = validateAndFormatE164Mobile(candidatePhone);

        if (!phoneValidation.valid || !phoneValidation.e164) {
          const errorDesc =
            phoneValidation.error || "Cliente sem telefone celular / WhatsApp válido no SAP.";
          console.log(`[sendSurveys] Telefone Inválido para NFe ${docNum}: ${errorDesc}`);

          const failedPayload: Record<string, unknown> = {
            sap_doc_entry: sale.docEntry,
            sap_doc_num: docNum,
            card_code: cardCode,
            card_name: cardName,
            contact_name: candidateContact,
            phone: candidatePhone || "NÃO ENCONTRADO",
            email: candidateEmail,
            invoice_date: formatInvoiceDateUTC(docDate),
            invoice_total: docTotal,
            template_id: template.id,
            rendered_message: errorDesc,
            created_by: userId,
            status: "failed",
            error_message: `Telefone Inválido para NFe ${docNum}: ${errorDesc}`,
            salesperson_name: salespersonName ?? null,
            bpl_name: bplName ?? null,
            bpl_id: bplId ?? null,
            environment: currentEnv,
          };

          let fRes = await supabaseAdmin.from("surveys").insert(failedPayload as any);
          if (fRes.error && (fRes.error.code === "PGRST204" || fRes.error.code === "42703")) {
            delete failedPayload.bpl_name;
            delete failedPayload.bpl_id;
            fRes = await supabaseAdmin.from("surveys").insert(failedPayload as any);
          }

          results.push({
            docEntry: sale.docEntry,
            docNum,
            ok: false,
            status: "failed",
            error: errorDesc,
          });
          continue;
        }

        const recipientPhone = phoneValidation.e164;
        const formattedDate = formatLocalizedDate(docDate);

        const templateVars = buildTemplateVariables({
          contactName: candidateContact,
          cardName: cardName,
          docNum,
          formattedDate,
          salespersonName,
        });

        const rendered = renderTemplate(template.body, templateVars);

        const surveyPayload: Record<string, unknown> = {
          sap_doc_entry: sale.docEntry,
          sap_doc_num: docNum,
          card_code: cardCode,
          card_name: cardName,
          contact_name: candidateContact,
          phone: recipientPhone,
          email: candidateEmail,
          invoice_date: formatInvoiceDateUTC(docDate),
          invoice_total: docTotal,
          template_id: template.id,
          rendered_message: rendered,
          created_by: userId,
          status: "pending",
          salesperson_name: salespersonName ?? null,
          bpl_name: bplName ?? null,
          bpl_id: bplId ?? null,
          environment: currentEnv,
        };

        let insertRes = await supabaseAdmin
          .from("surveys")
          .insert(surveyPayload as any)
          .select("id")
          .single();

        if (
          insertRes.error &&
          (insertRes.error.code === "PGRST204" || insertRes.error.code === "42703")
        ) {
          delete surveyPayload.bpl_name;
          delete surveyPayload.bpl_id;
          insertRes = await supabaseAdmin
            .from("surveys")
            .insert(surveyPayload as any)
            .select("id")
            .single();
        }

        if (insertRes.error || !insertRes.data) {
          if (
            insertRes.error?.code === "23505" ||
            insertRes.error?.message?.includes("duplicate")
          ) {
            results.push({
              docEntry: sale.docEntry,
              docNum,
              ok: false,
              status: "already_sent",
              error:
                "Pesquisa já está em processamento ou foi enviada por outro operador para esta Nota Fiscal.",
            });
            continue;
          }

          results.push({
            docEntry: sale.docEntry,
            docNum,
            ok: false,
            status: "failed",
            error: `Erro ao criar registro local de pesquisa: ${insertRes.error?.message}`,
          });
          continue;
        }

        const surveyId = insertRes.data.id;
        const completeVars = buildTemplateVariables({
          contactName: candidateContact,
          cardName: cardName,
          docNum,
          formattedDate,
          salespersonName,
          surveyId,
          baseUrl,
        });

        let dispatchSuccess = false;
        let lastError = "";
        let zenviaMessageId: string | null = null;
        const fullMessage = renderTemplate(template.body, completeVars);

        try {
          if (template.zenvia_template_id) {
            const zenviaRes = await sendWhatsAppTemplate({
              to: recipientPhone,
              templateId: template.zenvia_template_id,
              fields: completeVars,
            });
            zenviaMessageId = zenviaRes.id;
            dispatchSuccess = true;
          } else {
            const zenviaRes = await sendWhatsAppText({
              to: recipientPhone,
              text: fullMessage,
            });
            zenviaMessageId = zenviaRes.id;
            dispatchSuccess = true;
          }
        } catch (dispatchErr: unknown) {
          lastError = dispatchErr instanceof Error ? dispatchErr.message : String(dispatchErr);
        }

        if (dispatchSuccess) {
          const sentPayload = {
            status: "sent",
            zenvia_message_id: zenviaMessageId,
            rendered_message: fullMessage,
            sent_at: new Date().toISOString(),
            error_message: null,
          };

          let { error: sentUpdErr } = await supabaseAdmin
            .from("surveys")
            .update(sentPayload)
            .eq("id", surveyId);

          if (sentUpdErr) {
            console.error(
              `[sendSurveys] Erro ao atualizar pesquisa ${surveyId} para 'sent' após envio (retentando):`,
              sentUpdErr.message,
            );
            const retryUpd = await supabaseAdmin
              .from("surveys")
              .update(sentPayload)
              .eq("id", surveyId);
            sentUpdErr = retryUpd.error;

            if (sentUpdErr) {
              console.error(
                `[CRITICAL][sendSurveys] Pesquisa ${surveyId} enviada na Zenvia (${zenviaMessageId}), mas update para 'sent' falhou. Mantida como 'pending' para evitar reenvio duplicado:`,
                sentUpdErr.message,
              );
            }
          }

          results.push({
            docEntry: sale.docEntry,
            docNum,
            ok: true,
            status: "sent",
          });
        } else {
          const { error: failUpdErr } = await supabaseAdmin
            .from("surveys")
            .update({
              status: "failed",
              error_message: lastError,
            })
            .eq("id", surveyId);

          if (failUpdErr) {
            console.error(
              `[sendSurveys] Erro ao registrar status 'failed' para pesquisa ${surveyId}:`,
              failUpdErr.message,
            );
          }

          results.push({
            docEntry: sale.docEntry,
            docNum,
            ok: false,
            status: "failed",
            error: lastError,
          });
        }
      }

      return results;
    } finally {
      activeDispatchers.delete(userId);
    }
  });

export const logCsvExport = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((input: unknown) =>
    z
      .object({
        count: z.number(),
        dateFrom: z.string().optional(),
        dateTo: z.string().optional(),
        statusFilter: z.string().optional(),
      })
      .parse(input),
  )
  .handler(async ({ data, context }) => {
    await assertRoles(context, ["admin", "operador"]);
    const { userId } = context;
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    await supabaseAdmin.from("system_logs").insert({
      level: "info",
      category: "surveys_export",
      message: `Exportação de ${data.count} pesquisas para CSV`,
      user_id: userId,
      details: JSON.stringify({
        recordsExported: data.count,
        filters: {
          from: data.dateFrom,
          to: data.dateTo,
          status: data.statusFilter,
        },
      }),
    });

    return { ok: true };
  });

const ResendSchema = z.object({
  surveyId: pgUuid("Survey ID inválido"),
});

/**
 * Re-fetches the latest phone from SAP for a failed survey and re-dispatches the WhatsApp survey.
 */
export const resendSurvey = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((input: unknown) => ResendSchema.parse(input))
  .handler(async ({ data, context }) => {
    await assertRoles(context, ["admin", "operador"]);
    const { userId } = context;
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    const { data: survey, error: sErr } = await supabaseAdmin
      .from("surveys")
      .select("*, message_templates(id, body, zenvia_template_id)")
      .eq("id", data.surveyId)
      .maybeSingle();

    if (sErr || !survey) throw new Error("Pesquisa não encontrada.");

    // Validação de Regra de Negócio: Dias Úteis e Horário Comercial (08:00 às 18:00) para todas as ocasiões
    const now = new Date();
    const currentHourMin = getBrazilTimeString(now);

    if (!isBusinessDay(now)) {
      throw new Error(
        `Reenvio de pesquisas permitido apenas em dias úteis (Segunda a Sexta-feira, exceto feriados nacionais). Data atual: ${getBrazilDateString(now)}.`,
      );
    }

    if (!isCommercialHour(currentHourMin)) {
      throw new Error(
        `Reenvio de pesquisas permitido apenas em horário comercial (08:00 às 18:00). Horário atual em Belém: ${currentHourMin}.`,
      );
    }

    if (survey.status === "answered") {
      throw new Error("Esta pesquisa já foi respondida e não pode ser reenviada.");
    }

    if (survey.status !== "failed") {
      throw new Error(
        "Esta pesquisa já foi enviada ou está em processamento por outra operação.",
      );
    }

    // 1. Reserva atômica antes do reenvio: muda status de 'failed' para 'pending'
    // Impede que o cron ou outro operador reenvie o mesmo registro simultaneamente.
    const { data: reservedRow, error: reserveErr } = await supabaseAdmin
      .from("surveys")
      .update({
        status: "pending",
        updated_at: new Date().toISOString(),
      })
      .eq("id", survey.id)
      .eq("status", "failed")
      .select("id")
      .maybeSingle();

    if (reserveErr) {
      if (reserveErr.code === "23505" || reserveErr.message.includes("duplicate")) {
        throw new Error(
          "Já existe outra pesquisa ativa para esta Nota Fiscal e ambiente. Reenvio bloqueado para evitar duplicidade.",
        );
      }
      throw new Error(`Falha ao reservar pesquisa para reenvio: ${reserveErr.message}`);
    }

    if (!reservedRow) {
      throw new Error(
        "Esta pesquisa já está sendo processada por outra rotina de envio. Aguarde a conclusão.",
      );
    }

    const revertToFailed = async (errorMessage: string, phoneToSave?: string) => {
      const payload: {
        status: string;
        error_message: string;
        updated_at: string;
        phone?: string;
      } = {
        status: "failed",
        error_message: errorMessage,
        updated_at: new Date().toISOString(),
      };
      if (phoneToSave !== undefined) {
        payload.phone = phoneToSave;
      }
      const { error: revErr } = await supabaseAdmin
        .from("surveys")
        .update(payload)
        .eq("id", survey.id);
      if (revErr) {
        console.error(
          `[resendSurvey] Erro ao reverter pesquisa ${survey.id} para 'failed':`,
          revErr.message,
        );
      }
    };

    // Fetch fresh BP contact directly from SAP (fail-closed)
    const { getBusinessPartnerContact, pickPhone, hasExplicitSurveyConsent } =
      await import("@/integrations/sap/sap-client.server");
    let bp: Awaited<ReturnType<typeof getBusinessPartnerContact>> = null;
    try {
      bp = await getBusinessPartnerContact(survey.card_code, true);
    } catch (bpErr) {
      const msg = bpErr instanceof Error ? bpErr.message : String(bpErr);
      await revertToFailed(`Falha ao consultar Parceiro no SAP: ${msg}`);
      throw new Error(`Falha ao consultar Parceiro no SAP: ${msg}`);
    }

    if (!bp) {
      const msg =
        "Parceiro de negócios não confirmado no SAP. Impossível validar opt-out e contato oficial.";
      await revertToFailed(msg);
      throw new Error(msg);
    }

    // Check provisional explicit consent rule (blocks null, empty, or "0")
    const consent = hasExplicitSurveyConsent(bp.U_RecebePesquisa);
    if (!consent.allowed) {
      const msg =
        consent.reason ||
        "Envio bloqueado: cliente sem consentimento explícito (U_RecebePesquisa) no SAP.";
      await revertToFailed(msg);
      throw new Error(msg);
    }

    const freshPhone = pickPhone(bp);
    const phoneValidation = validateAndFormatE164Mobile(freshPhone);

    if (!phoneValidation.valid || !phoneValidation.e164) {
      const errorDesc =
        phoneValidation.error || "Cliente continua sem telefone celular / WhatsApp válido no SAP.";
      await revertToFailed(
        `Telefone Inválido para NFe ${survey.sap_doc_num}: ${errorDesc}`,
        freshPhone || "NÃO ENCONTRADO",
      );
      throw new Error(errorDesc);
    }

    const recipientPhone = phoneValidation.e164;

    const template = survey.message_templates;
    if (!template) {
      await revertToFailed("Modelo de mensagem associado não encontrado.");
      throw new Error("Modelo de mensagem associado não encontrado.");
    }

    const baseUrl = getSafeBaseUrl(getRequest());

    const dispatchCategory = ((survey as { dispatch_category?: string | null }).dispatch_category ||
      "nps") as "nps" | "winback" | "birthday" | "campaigns";
    const isRelationship = dispatchCategory !== "nps";
    const formattedDate = isRelationship
      ? dispatchCategory === "winback" && survey.invoice_date
        ? formatLocalizedDate(survey.invoice_date)
        : formatLocalizedDate(
            (survey as { dispatch_date?: string | null }).dispatch_date || getBrazilDateString(now),
          )
      : formatLocalizedDate(survey.invoice_date);

    const templateVars = buildTemplateVariables({
      contactName: survey.contact_name || bp.ContactPerson || bp.CardName,
      cardName: survey.card_name || bp.CardName,
      docNum: isRelationship ? null : survey.sap_doc_num,
      formattedDate,
      salespersonName: isRelationship ? null : survey.salesperson_name,
      surveyId: survey.id,
      baseUrl,
    });

    const rendered = renderTemplate(template.body, templateVars);
    const sanitizedMensagem = rendered.replace(/[\r\n\t]+/g, " ").replace(/ {2,}/g, " ").trim();
    const templateFields = { ...templateVars, ...(sanitizedMensagem ? { mensagem: sanitizedMensagem } : {}) };

    let sentMessageId: string | null = null;
    try {
      if (template.zenvia_template_id) {
        const res = await sendWhatsAppTemplate({
          to: recipientPhone,
          templateId: template.zenvia_template_id,
          fields: templateFields,
        });
        sentMessageId = res.id;
      } else {
        const res = await sendWhatsAppText({
          to: recipientPhone,
          text: rendered,
        });
        sentMessageId = res.id;
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      await revertToFailed(msg, recipientPhone);
      throw new Error(msg);
    }

    // Zenvia message was sent! Update status to 'sent' and verify DB update result.
    // Never revert to 'failed' once sentMessageId exists.
    const sentPayload = {
      status: "sent",
      phone: recipientPhone,
      sent_at: new Date().toISOString(),
      zenvia_message_id: sentMessageId,
      rendered_message: rendered,
      error_message: null,
      updated_at: new Date().toISOString(),
    };

    let { error: sentUpdErr } = await supabaseAdmin
      .from("surveys")
      .update(sentPayload)
      .eq("id", survey.id);

    if (sentUpdErr) {
      console.error(
        `[resendSurvey] Erro ao atualizar pesquisa ${survey.id} para 'sent' (retentando):`,
        sentUpdErr.message,
      );
      const retryUpd = await supabaseAdmin
        .from("surveys")
        .update(sentPayload)
        .eq("id", survey.id);
      sentUpdErr = retryUpd.error;

      if (sentUpdErr) {
        console.error(
          `[CRITICAL][resendSurvey] Pesquisa ${survey.id} enviada na Zenvia (${sentMessageId}), mas update para 'sent' falhou. Mantida como 'pending' para evitar reenvio duplicado:`,
          sentUpdErr.message,
        );
      }
    }

    // Propaga o telefone atualizado para todas as demais pesquisas deste mesmo cliente
    const { error: propErr } = await supabaseAdmin
      .from("surveys")
      .update({ phone: recipientPhone })
      .eq("card_code", survey.card_code)
      .neq("id", survey.id);

    if (propErr) {
      console.warn(
        `[resendSurvey] Aviso: falha ao propagar telefone atualizado para outros registros do cliente ${survey.card_code}:`,
        propErr.message,
      );
    }

    return { ok: true, phone: recipientPhone };
  });

export const syncClientContactFromSap = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((input: unknown) =>
    z
      .object({
        cardCode: z
          .string()
          .trim()
          .min(1)
          .max(50)
          .regex(/^[A-Za-z0-9._-]+$/, "Código de parceiro inválido"),
      })
      .parse(input),
  )
  .handler(async ({ data, context }) => {
    await assertRoles(context, ["admin", "operador"]);
    if (data.cardCode.toUpperCase().startsWith("TESTE")) {
      throw new Error("Envios de teste não possuem cadastro no SAP para sincronizar.");
    }
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { getBusinessPartnerContact, pickPhone } =
      await import("@/integrations/sap/sap-client.server");
    const bp = await getBusinessPartnerContact(data.cardCode, true);
    if (!bp) {
      throw new Error(
        `Parceiro ${data.cardCode} não encontrado no SAP. Nenhum número foi alterado.`,
      );
    }
    const rawPhone = pickPhone(bp);
    const contactName = bp.ContactPerson ?? bp.CardName ?? null;

    const validation = validateAndFormatE164Mobile(rawPhone);
    const phoneToSave = validation.e164 || rawPhone;
    if (!phoneToSave) {
      throw new Error(
        `Nenhum telefone cadastrado no SAP para ${data.cardCode}. Os registros existentes foram mantidos.`,
      );
    }

    // Atualiza em todas as pesquisas deste cliente no banco
    await supabaseAdmin
      .from("surveys")
      .update({
        phone: phoneToSave,
        ...(contactName ? { contact_name: contactName } : {}),
      })
      .eq("card_code", data.cardCode);

    return {
      cardCode: data.cardCode,
      phone: phoneToSave,
      contactName,
      valid: validation.valid,
    };
  });

export const syncAllFailedContactsFromSap = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((input: unknown) =>
    z
      .object({
        cardCodes: z
          .array(z.string().trim().min(1).max(50))
          .max(500, "Máximo de 500 parceiros por lote")
          .optional(),
      })
      .parse(input),
  )
  .handler(async ({ data, context }) => {
    await assertRoles(context, ["admin", "operador"]);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { fetchBusinessPartnersBatch, pickPhone } =
      await import("@/integrations/sap/sap-client.server");

    let cardCodesToFetch = data.cardCodes?.filter(Boolean) || [];

    if (cardCodesToFetch.length === 0) {
      const { data: failedSurveys } = await supabaseAdmin
        .from("surveys")
        .select("card_code")
        .eq("status", "failed");

      cardCodesToFetch = Array.from(
        new Set((failedSurveys || []).map((s) => s.card_code).filter(Boolean)),
      ) as string[];
    }

    cardCodesToFetch = cardCodesToFetch.filter((c) => !c.toUpperCase().startsWith("TESTE"));
    if (cardCodesToFetch.length === 0) {
      return { total: 0, updated: 0 };
    }

    // Busca contatos atualizados em lote direto do SAP (bypassing cache)
    const bpMap = await fetchBusinessPartnersBatch(cardCodesToFetch, 8, true);

    let updatedCount = 0;
    for (const [cardCode, bp] of bpMap.entries()) {
      if (!bp) continue;
      const rawPhone = pickPhone(bp);
      const contactName = bp.ContactPerson ?? bp.CardName ?? null;
      const validation = validateAndFormatE164Mobile(rawPhone);
      const phoneToSave = validation.e164 || rawPhone;
      if (!phoneToSave) continue;

      await supabaseAdmin
        .from("surveys")
        .update({
          phone: phoneToSave,
          ...(contactName ? { contact_name: contactName } : {}),
        })
        .eq("card_code", cardCode);

      updatedCount++;
    }

    return { total: cardCodesToFetch.length, updated: updatedCount };
  });

/**
 * Item 10: Lists surveys stuck in `pending` for longer than the configured threshold (`pending_stale_minutes`),
 * enriching with Zenvia webhook reconciliation info when `zenvia_message_id` is available.
 */
export const listStalePendingSurveys = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    await assertRoles(context, ["admin", "operador"]);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { getSurveyDispatchCategory } = await import("./types");

    const { data: rawSettings } = await supabaseAdmin
      .from("app_settings")
      .select("*")
      .eq("id", 1)
      .maybeSingle();

    const settingsObj = (rawSettings ?? {}) as Record<string, unknown>;
    const currentEnv = (settingsObj.current_environment as "test" | "production") || "test";
    const rawCustom = Array.isArray(settingsObj.custom_subgroups)
      ? (settingsObj.custom_subgroups as Array<Record<string, unknown>>)
      : [];
    const metaEntry = rawCustom.find((item) => item?.__meta === "winback_config");

    const staleMinutes =
      typeof settingsObj.pending_stale_minutes === "number"
        ? settingsObj.pending_stale_minutes
        : typeof metaEntry?.pending_stale_minutes === "number"
          ? metaEntry.pending_stale_minutes
          : 30;

    const cutoffIso = new Date(Date.now() - staleMinutes * 60 * 1000).toISOString();

    const { data: rows, error } = await supabaseAdmin
      .from("surveys")
      .select("*, message_templates(id, name, type)")
      .eq("status", "pending")
      .eq("environment", currentEnv)
      .lte("updated_at", cutoffIso)
      .order("updated_at", { ascending: true })
      .limit(100);

    if (error) throw new Error(error.message);

    const items = [];
    for (const row of rows ?? []) {
      let webhookStatus: string | null = null;
      if (row.zenvia_message_id) {
        webhookStatus = `ID Zenvia registrado (${row.zenvia_message_id})`;
        try {
          const { data: whEvents } = await supabaseAdmin
            .from("webhook_events")
            .select("id, event_type")
            .ilike("id", `%${row.zenvia_message_id}%`)
            .limit(1);
          if (whEvents && whEvents.length > 0) {
            webhookStatus = `Confirmado via Webhook Zenvia (${whEvents[0].event_type})`;
          }
        } catch {
          // ignore if webhook_events query fails
        }
      }

      items.push({
        id: row.id,
        created_at: row.created_at,
        updated_at: row.updated_at,
        card_code: row.card_code,
        card_name: row.card_name,
        contact_name: row.contact_name,
        sap_doc_num: row.sap_doc_num,
        dispatch_category: getSurveyDispatchCategory(row as never),
        zenvia_message_id: row.zenvia_message_id,
        webhookStatus,
        rendered_message: row.rendered_message,
      });
    }

    return {
      staleMinutes,
      items,
    };
  });

/**
 * Item 10: Manually resolves a stale `pending` survey according to the operator's decision:
 * - `mark_sent`: marks the survey as `sent` (preserving or setting `sent_at`).
 * - `release_for_retry`: marks the survey as `failed` so it can be retried.
 */
export const resolveStalePendingSurvey = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((input: unknown) =>
    z
      .object({
        surveyId: pgUuid("ID de pesquisa inválido"),
        resolution: z.enum(["mark_sent", "release_for_retry"]),
      })
      .parse(input),
  )
  .handler(async ({ data, context }) => {
    await assertRoles(context, ["admin", "operador"]);
    const { userId } = context;
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    const { data: existing, error: fetchErr } = await supabaseAdmin
      .from("surveys")
      .select("id, status, sent_at, card_code, sap_doc_num, zenvia_message_id")
      .eq("id", data.surveyId)
      .maybeSingle();

    if (fetchErr || !existing) {
      throw new Error("Registro de disparo não encontrado.");
    }
    if (existing.status !== "pending") {
      throw new Error(`Este registro não está mais pendente (status atual: ${existing.status}).`);
    }

    const nowIso = new Date().toISOString();

    if (data.resolution === "mark_sent") {
      const { error: updErr } = await supabaseAdmin
        .from("surveys")
        .update({
          status: "sent",
          sent_at: existing.sent_at || nowIso,
          updated_at: nowIso,
          error_message: null,
        })
        .eq("id", existing.id)
        .eq("status", "pending");

      if (updErr) throw new Error(updErr.message);
    } else {
      const { error: updErr } = await supabaseAdmin
        .from("surveys")
        .update({
          status: "failed",
          updated_at: nowIso,
          error_message:
            "Registro pendente liberado manualmente pelo operador para nova tentativa.",
        })
        .eq("id", existing.id)
        .eq("status", "pending");

      if (updErr) throw new Error(updErr.message);
    }

    await supabaseAdmin.from("system_logs").insert({
      level: "info",
      category: "pending_reconciliation",
      message: `Registro pendente ${existing.id} (${existing.card_code}) resolvido manualmente como "${data.resolution === "mark_sent" ? "enviado" : "liberado para nova tentativa"}"`,
      user_id: userId,
      details: JSON.stringify({
        surveyId: existing.id,
        cardCode: existing.card_code,
        sapDocNum: existing.sap_doc_num,
        zenviaMessageId: existing.zenvia_message_id,
        resolution: data.resolution,
      }),
    });

    return { ok: true, resolution: data.resolution };
  });
