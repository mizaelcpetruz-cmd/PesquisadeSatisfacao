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

// In-flight concurrency lock to prevent overlapping dispatches per user (Item 20)
const activeDispatchers = new Set<string>();

const SendSchema = z.object({
  templateId: z.string().uuid("Template ID inválido"),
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
        .select("id, body, zenvia_template_id")
        .eq("id", data.templateId)
        .maybeSingle();
      if (tErr || !template) throw new Error("Modelo de mensagem não encontrado.");

      const { data: settings } = await supabaseAdmin
        .from("app_settings")
        .select("current_environment")
        .eq("id", 1)
        .maybeSingle();
      const currentEnv = settings?.current_environment || "test";

      const baseUrl = getSafeBaseUrl(getRequest());

      // Carregar devoluções (CreditNotes) e mapa de vendedores oficiais do SAP
      const [returnedDocEntries, salesPersonsMap] = await Promise.all([
        fetchReturnedInvoiceDocEntries(),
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

        // Verificação estrita de Opt-Out na fonte oficial (U_RecebePesquisa no SAP)
        if (bp.U_RecebePesquisa === "0" || bp.U_RecebePesquisa === 0) {
          results.push({
            docEntry: sale.docEntry,
            docNum,
            ok: false,
            status: "opt_out",
            error: "Cliente optou por não receber pesquisas (U_RecebePesquisa = 0 no SAP).",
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
          if (fRes.error && fRes.error.code === "PGRST204") {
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

        if (insertRes.error && insertRes.error.code === "PGRST204") {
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
            const fullMessage = renderTemplate(template.body, completeVars);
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
          await supabaseAdmin
            .from("surveys")
            .update({
              status: "sent",
              zenvia_message_id: zenviaMessageId,
              sent_at: new Date().toISOString(),
              error_message: null,
            })
            .eq("id", surveyId);

          results.push({
            docEntry: sale.docEntry,
            docNum,
            ok: true,
            status: "sent",
          });
        } else {
          await supabaseAdmin
            .from("surveys")
            .update({
              status: "failed",
              error_message: lastError,
            })
            .eq("id", surveyId);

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
  surveyId: z.string().uuid("Survey ID inválido"),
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

    // Fetch fresh BP contact directly from SAP (fail-closed)
    const { getBusinessPartnerContact, pickPhone } =
      await import("@/integrations/sap/sap-client.server");
    const bp = await getBusinessPartnerContact(survey.card_code, true);

    if (!bp) {
      throw new Error(
        "Parceiro de negócios não confirmado no SAP. Impossível validar opt-out e contato oficial.",
      );
    }

    // Check opt-out
    if (bp.U_RecebePesquisa === "0" || bp.U_RecebePesquisa === 0) {
      throw new Error("Cliente optou por não receber pesquisas de satisfação (Opt-Out no SAP).");
    }

    const freshPhone = pickPhone(bp);
    const phoneValidation = validateAndFormatE164Mobile(freshPhone);

    if (!phoneValidation.valid || !phoneValidation.e164) {
      const errorDesc =
        phoneValidation.error || "Cliente continua sem telefone celular / WhatsApp válido no SAP.";
      await supabaseAdmin
        .from("surveys")
        .update({
          phone: freshPhone || "NÃO ENCONTRADO",
          error_message: `Telefone Inválido para NFe ${survey.sap_doc_num}: ${errorDesc}`,
        })
        .eq("id", survey.id);
      throw new Error(errorDesc);
    }

    const recipientPhone = phoneValidation.e164;

    const template = survey.message_templates;
    if (!template) throw new Error("Modelo de mensagem associado não encontrado.");

    const baseUrl = getSafeBaseUrl(getRequest());

    const templateVars = buildTemplateVariables({
      contactName: survey.contact_name,
      cardName: survey.card_name,
      docNum: survey.sap_doc_num,
      formattedDate: survey.invoice_date,
      salespersonName: survey.salesperson_name,
      surveyId: survey.id,
      baseUrl,
    });

    const rendered = renderTemplate(template.body, templateVars);

    try {
      if (template.zenvia_template_id) {
        const res = await sendWhatsAppTemplate({
          to: recipientPhone,
          templateId: template.zenvia_template_id,
          fields: templateVars,
        });

        await supabaseAdmin
          .from("surveys")
          .update({
            status: "sent",
            phone: recipientPhone,
            sent_at: new Date().toISOString(),
            zenvia_message_id: res.id,
            rendered_message: rendered,
            error_message: null,
          })
          .eq("id", survey.id);
      } else {
        const res = await sendWhatsAppText({
          to: recipientPhone,
          text: rendered,
        });

        await supabaseAdmin
          .from("surveys")
          .update({
            status: "sent",
            phone: recipientPhone,
            sent_at: new Date().toISOString(),
            zenvia_message_id: res.id,
            rendered_message: rendered,
            error_message: null,
          })
          .eq("id", survey.id);
      }

      // Propaga o telefone atualizado para todas as demais pesquisas deste mesmo cliente
      await supabaseAdmin
        .from("surveys")
        .update({ phone: recipientPhone })
        .eq("card_code", survey.card_code)
        .neq("id", survey.id);

      return { ok: true, phone: recipientPhone };
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      await supabaseAdmin
        .from("surveys")
        .update({
          phone: recipientPhone,
          error_message: msg,
        })
        .eq("id", survey.id);
      throw new Error(msg);
    }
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
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { getBusinessPartnerContact, pickPhone } =
      await import("@/integrations/sap/sap-client.server");
    const bp = await getBusinessPartnerContact(data.cardCode, true);
    const rawPhone = pickPhone(bp);
    const contactName = bp?.ContactPerson ?? bp?.CardName ?? null;

    const validation = validateAndFormatE164Mobile(rawPhone);
    const phoneToSave = validation.e164 || rawPhone || "NÃO ENCONTRADO";

    // Atualiza em todas as pesquisas deste cliente no banco
    await supabaseAdmin
      .from("surveys")
      .update({
        phone: phoneToSave,
        contact_name: contactName,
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

    if (cardCodesToFetch.length === 0) {
      return { total: 0, updated: 0 };
    }

    // Busca contatos atualizados em lote direto do SAP (bypassing cache)
    const bpMap = await fetchBusinessPartnersBatch(cardCodesToFetch, 8, true);

    let updatedCount = 0;
    for (const [cardCode, bp] of bpMap.entries()) {
      const rawPhone = pickPhone(bp);
      const contactName = bp?.ContactPerson ?? bp?.CardName ?? null;
      const validation = validateAndFormatE164Mobile(rawPhone);
      const phoneToSave = validation.e164 || rawPhone || "NÃO ENCONTRADO";

      await supabaseAdmin
        .from("surveys")
        .update({
          phone: phoneToSave,
          contact_name: contactName,
        })
        .eq("card_code", cardCode);

      updatedCount++;
    }

    return { total: cardCodesToFetch.length, updated: updatedCount };
  });
