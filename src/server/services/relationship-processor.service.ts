import { supabaseAdmin } from "@/integrations/supabase/client.server";
import {
  hasExplicitSurveyConsent,
  listBusinessPartnerContacts,
  listClosedInvoices,
  pickPhone,
} from "@/integrations/sap/sap-client.server";
import type { ContactInfo } from "@/integrations/sap/sap.types";
import {
  buildTemplateVariables,
  renderTemplate,
  sendWhatsAppTemplate,
  sendWhatsAppText,
} from "@/integrations/zenvia/zenvia.server";
import { getNormalizedCategory, isTemplateActive } from "@/features/templates/types";
import { getBrazilDateString, formatLocalizedDate } from "@/core/utils/date.utils";
import { validateAndFormatE164Mobile } from "@/core/utils/phone.utils";

type RelationshipType = "winback" | "customer_birthday" | "company_anniversary" | "one_off";
type Template = {
  id: string;
  name: string;
  type?: string | null;
  body: string;
  zenvia_template_id?: string | null;
};

type RelationshipSchedule = {
  id: string;
  name: string;
  period: string;
  audience_card_codes?: string[] | null;
  message_templates?: Template | null;
};

type RelationshipSettings = {
  current_environment?: string | null;
  winback_enabled?: boolean | null;
  inactivity_days_threshold?: number | null;
  winback_cooldown_days?: number | null;
  winback_min_historical_orders?: number | null;
  company_anniversary_field?: string | null;
  blocked_subgroups?: string[] | null;
};

const CATEGORY_BY_RELATIONSHIP: Record<RelationshipType, "winback" | "birthday" | "campaigns"> = {
  winback: "winback",
  customer_birthday: "birthday",
  company_anniversary: "birthday",
  one_off: "campaigns",
};

function relationshipType(period: string): RelationshipType | null {
  if (period.startsWith("rel:winback:")) return "winback";
  if (period === "rel:customer_birthday") return "customer_birthday";
  if (period === "rel:company_anniversary") return "company_anniversary";
  if (period === "rel:one_off") return "one_off";
  return null;
}

function dateParts(value: unknown): { month: number; day: number } | null {
  if (typeof value !== "string") return null;
  const match = value.trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!match) return null;
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  return { month, day };
}

function matchesToday(value: unknown, today: string): boolean {
  const parts = dateParts(value);
  return Boolean(parts && parts.month === Number(today.slice(5, 7)) && parts.day === Number(today.slice(8, 10)));
}

function contactBirthday(bp: ContactInfo, today: string) {
  const contact = (bp.ContactEmployees ?? []).find((item) =>
    [item.DateOfBirth, item.BirthDate, item.U_DataNascimento, item.U_U_DataNascimento].some((date) =>
      matchesToday(date, today),
    ),
  );
  if (!contact) return null;
  return {
    name:
      contact.Name?.trim() ||
      `${contact.FirstName ?? ""} ${contact.LastName ?? ""}`.trim() ||
      bp.ContactPerson ||
      bp.CardName,
    birthday:
      contact.DateOfBirth ||
      contact.BirthDate ||
      contact.U_DataNascimento ||
      contact.U_U_DataNascimento ||
      null,
  };
}

function isBlockedSubgroup(bp: ContactInfo, blockedSubgroups: string[]): boolean {
  const subgroup = bp.U_Subgrupo?.trim().toLowerCase() || "";
  const groupCode = bp.GroupCode == null ? "" : String(bp.GroupCode).trim();
  return blockedSubgroups.some((entry) => {
    const [blockedGroup, blockedName] = entry.split(":");
    return (
      blockedGroup?.trim() === groupCode &&
      blockedName?.trim().toLowerCase() === subgroup
    );
  });
}

function purchaseCutoff(today: string, inactivityDays: number): string {
  const date = new Date(`${today}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() - inactivityDays);
  return date.toISOString().slice(0, 10);
}

export class RelationshipProcessorService {
  static async processSchedule(
    schedule: RelationshipSchedule,
    currentEnv: string,
    baseUrl: string,
  ): Promise<{ schedule: string; sent: number; failed: number; error?: string }> {
    const type = relationshipType(schedule.period);
    if (!type) {
      return { schedule: schedule.name, sent: 0, failed: 0, error: "Tipo de relacionamento inválido." };
    }

    const template = schedule.message_templates;
    if (!template || !isTemplateActive(template)) {
      return { schedule: schedule.name, sent: 0, failed: 0, error: "Modelo ausente ou inativo." };
    }
    if (getNormalizedCategory(template.type, template.name) !== getNormalizedCategory(type)) {
      return { schedule: schedule.name, sent: 0, failed: 0, error: "Modelo incompatível com o agendamento." };
    }

    const { data: rawSettings, error: settingsError } = await supabaseAdmin
      .from("app_settings")
      .select("winback_enabled, inactivity_days_threshold, winback_cooldown_days, winback_min_historical_orders, company_anniversary_field, blocked_subgroups")
      .eq("id", 1)
      .maybeSingle();
    if (settingsError) throw new Error(`Falha ao carregar configurações: ${settingsError.message}`);
    const settings = (rawSettings ?? {}) as RelationshipSettings;

    if (type === "winback" && settings.winback_enabled === false) {
      return { schedule: schedule.name, sent: 0, failed: 0, error: "Reativação pausada nas configurações." };
    }
    if (type === "company_anniversary" && !settings.company_anniversary_field?.trim()) {
      return {
        schedule: schedule.name,
        sent: 0,
        failed: 0,
        error: "Configure em Configurações o campo SAP que contém a data de fundação da empresa.",
      };
    }

    const today = getBrazilDateString();
    const customers = await listBusinessPartnerContacts(
      type === "company_anniversary" ? settings.company_anniversary_field || "" : "",
    );
    const customerByCode = new Map(customers.map((bp) => [bp.CardCode, bp]));
    const blockedSubgroups = settings.blocked_subgroups ?? [];
    const inactivityDays = Number(schedule.period.split(":")[2] || settings.inactivity_days_threshold || 120);
    let eligibleCustomers = customers;
    let lastPurchaseByCustomer = new Map<string, { date: string; orders: number }>();

    if (type === "winback") {
      const from = `${Number(today.slice(0, 4)) - 5}-01-01`;
      const invoices = await listClosedInvoices({ from, to: today, maxRecords: 10000 });
      lastPurchaseByCustomer = new Map();
      for (const invoice of invoices) {
        const prior = lastPurchaseByCustomer.get(invoice.CardCode);
        if (!prior) {
          lastPurchaseByCustomer.set(invoice.CardCode, { date: invoice.DocDate.slice(0, 10), orders: 1 });
        } else {
          prior.orders++;
          if (invoice.DocDate.slice(0, 10) > prior.date) prior.date = invoice.DocDate.slice(0, 10);
        }
      }
      const cutoff = purchaseCutoff(today, inactivityDays);
      const cooldownDays = Math.max(1, Number(settings.winback_cooldown_days || 30));
      const cooldownFrom = purchaseCutoff(today, cooldownDays);
      const { data: recentlyContacted, error: recentError } = await supabaseAdmin
        .from("surveys")
        .select("card_code")
        .eq("dispatch_category", "winback")
        .eq("environment", currentEnv)
        .gte("created_at", `${cooldownFrom}T00:00:00Z`)
        .in("status", ["pending", "sent", "sent_email", "answered"]);
      if (recentError) throw new Error(`Falha ao validar carência de reativação: ${recentError.message}`);
      const recentCodes = new Set((recentlyContacted ?? []).map((item) => item.card_code as string));
      const minOrders = Math.max(1, Number(settings.winback_min_historical_orders || 1));
      eligibleCustomers = customers.filter((bp) => {
        const purchase = lastPurchaseByCustomer.get(bp.CardCode);
        return Boolean(
          purchase &&
            purchase.orders >= minOrders &&
            purchase.date <= cutoff &&
            !recentCodes.has(bp.CardCode),
        );
      });
    } else if (type === "customer_birthday") {
      eligibleCustomers = customers.filter((bp) => contactBirthday(bp, today) !== null);
    } else if (type === "company_anniversary") {
      const field = settings.company_anniversary_field || "";
      eligibleCustomers = customers.filter((bp) => matchesToday(bp[field], today));
    } else {
      const codes = [...new Set(schedule.audience_card_codes ?? [])];
      if (codes.length === 0) {
        return { schedule: schedule.name, sent: 0, failed: 0, error: "Campanha sem destinatários configurados." };
      }
      eligibleCustomers = codes.map((code) => customerByCode.get(code)).filter((bp): bp is ContactInfo => Boolean(bp));
    }

    let sent = 0;
    let failed = 0;
    for (const bp of eligibleCustomers) {
      if (!bp.CardCode || !bp.CardName || isBlockedSubgroup(bp, blockedSubgroups)) continue;
      const consent = hasExplicitSurveyConsent(bp.U_RecebePesquisa);
      if (!consent.allowed) continue;

      const phoneCheck = validateAndFormatE164Mobile(pickPhone(bp));
      if (!phoneCheck.valid || !phoneCheck.e164) continue;

      const birthday = type === "customer_birthday" ? contactBirthday(bp, today) : null;
      const purchase = type === "winback" ? lastPurchaseByCustomer.get(bp.CardCode) : null;
      const { data: dispatchRow, error: insertError } = await supabaseAdmin
        .from("surveys")
        .insert({
          sap_doc_entry: null,
          sap_doc_num: null,
          card_code: bp.CardCode,
          card_name: bp.CardName,
          contact_name: birthday?.name || bp.ContactPerson || bp.CardName,
          phone: phoneCheck.e164,
          invoice_date: type === "winback" ? purchase?.date : null,
          invoice_total: null,
          template_id: template.id,
          rendered_message: template.body,
          status: "pending",
          environment: currentEnv,
          dispatch_category: CATEGORY_BY_RELATIONSHIP[type],
          schedule_id: schedule.id,
          dispatch_date: today,
        })
        .select("id")
        .single();

      if (insertError?.code === "23505") continue;
      if (insertError || !dispatchRow) {
        failed++;
        console.error("[RelationshipProcessor] Não foi possível reservar o envio:", insertError?.message);
        continue;
      }

      const variables = buildTemplateVariables({
        contactName: birthday?.name || bp.ContactPerson || bp.CardName,
        cardName: bp.CardName,
        docNum: null,
        formattedDate: type === "winback" && purchase ? formatLocalizedDate(purchase.date) : "",
        surveyId: dispatchRow.id,
        baseUrl,
      });

      try {
        let messageId: string;
        if (template.zenvia_template_id) {
          messageId = (await sendWhatsAppTemplate({
            to: phoneCheck.e164,
            templateId: template.zenvia_template_id,
            fields: variables,
          })).id;
        } else {
          messageId = (await sendWhatsAppText({
            to: phoneCheck.e164,
            text: renderTemplate(template.body, variables),
          })).id;
        }

        const { error: sentUpdateError } = await supabaseAdmin
          .from("surveys")
          .update({ status: "sent", sent_at: new Date().toISOString(), zenvia_message_id: messageId })
          .eq("id", dispatchRow.id)
          .eq("status", "pending");
        if (sentUpdateError) {
          console.error(`[RelationshipProcessor] Mensagem ${messageId} enviada, mas registro ${dispatchRow.id} ficou pendente:`, sentUpdateError.message);
        }
        sent++;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        const { error: failedUpdateError } = await supabaseAdmin
          .from("surveys")
          .update({ status: "failed", error_message: message })
          .eq("id", dispatchRow.id)
          .eq("status", "pending");
        if (failedUpdateError) console.error("[RelationshipProcessor] Falha ao registrar erro de envio:", failedUpdateError.message);
        failed++;
        console.error(`[RelationshipProcessor] Falha ao enviar para ${bp.CardCode}:`, message);
      }
    }

    return { schedule: schedule.name, sent, failed };
  }
}
