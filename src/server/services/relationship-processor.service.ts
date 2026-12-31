import { supabaseAdmin } from "@/integrations/supabase/client.server";
import {
  getCustomerPurchaseSummaries,
  hasExplicitSurveyConsent,
  listBusinessPartnerContacts,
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
import {
  getBrazilDateString,
  formatLocalizedDate,
  isBusinessDay,
} from "@/core/utils/date.utils";
import { validateAndFormatE164Mobile } from "@/core/utils/phone.utils";

export type RelationshipType =
  | "winback"
  | "customer_birthday"
  | "company_anniversary"
  | "one_off";

export type Template = {
  id: string;
  name: string;
  type?: string | null;
  body: string;
  zenvia_template_id?: string | null;
};

export type RelationshipSchedule = {
  id: string;
  name: string;
  period: string;
  last_run_at?: string | null;
  max_dispatches_per_run?: number | null;
  audience_card_codes?: string[] | null;
  message_templates?: Template | null;
};

export type RelationshipSettings = {
  current_environment?: string | null;
  winback_enabled?: boolean | null;
  inactivity_days_threshold?: number | null;
  winback_cooldown_days?: number | null;
  winback_min_historical_orders?: number | null;
  company_anniversary_field?: string | null;
  blocked_subgroups?: string[] | null;
  auto_dispatch_paused?: boolean | null;
  max_dispatches_per_run?: number | null;
};

export interface ScheduleExecutionExcludedCounts {
  noConsent: number;
  invalidPhone: number;
  blockedSubgroup: number;
  notFoundInSap: number;
}

export interface ScheduleExecutionSummary {
  scheduleId?: string;
  schedule: string;
  executedAt: string;
  category: "nps" | "winback" | "birthday" | "campaigns";
  eligible: number;
  sent: number;
  failed: number;
  alreadySent: number;
  remainingByLimit: number;
  limitApplied: number | null;
  excluded: ScheduleExecutionExcludedCounts;
  targetDates?: string[];
  phoneSourceNote?: string;
  error?: string;
}

export interface OneOffCampaignPreviewResult {
  informedCount: number;
  uniqueInformedCount: number;
  foundCount: number;
  notFoundCodes: string[];
  noConsentCount: number;
  noConsentCodes: string[];
  invalidPhoneCount: number;
  invalidPhoneCodes: string[];
  blockedSubgroupCount: number;
  blockedSubgroupCodes: string[];
  finalRecipientsCount: number;
  finalRecipients: Array<{
    cardCode: string;
    cardName: string;
    contactName: string;
  }>;
}

const CATEGORY_BY_RELATIONSHIP: Record<
  RelationshipType,
  "winback" | "birthday" | "campaigns"
> = {
  winback: "winback",
  customer_birthday: "birthday",
  company_anniversary: "birthday",
  one_off: "campaigns",
};

export function relationshipType(period: string): RelationshipType | null {
  if (period.startsWith("rel:winback:")) return "winback";
  if (period === "rel:customer_birthday") return "customer_birthday";
  if (period === "rel:company_anniversary") return "company_anniversary";
  if (period === "rel:one_off") return "one_off";
  return null;
}

export function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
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

/**
 * Checks if a birth/anniversary date matches a target calendar date (YYYY-MM-DD).
 * Rule for Feb 29 in non-leap years: celebrated on Feb 28 (02-28).
 */
export function matchesBirthdayOnDate(value: unknown, targetDate: string): boolean {
  const parts = dateParts(value);
  if (!parts) return false;

  const targetYear = Number(targetDate.slice(0, 4));
  const targetMonth = Number(targetDate.slice(5, 7));
  const targetDay = Number(targetDate.slice(8, 10));

  if (parts.month === targetMonth && parts.day === targetDay) {
    return true;
  }

  // Handle Feb 29 birthdays in non-leap years on Feb 28
  if (
    parts.month === 2 &&
    parts.day === 29 &&
    !isLeapYear(targetYear) &&
    targetMonth === 2 &&
    targetDay === 28
  ) {
    return true;
  }

  return false;
}

/**
 * Computes the list of calendar dates (YYYY-MM-DD) whose birthdays should be processed on `todayStr`.
 * Includes `todayStr` plus any non-business days (weekends/holidays) that occurred since `lastRunAt`
 * (or immediately preceding consecutive non-business days when `lastRunAt` is not set).
 */
export function getBirthdayTargetDates(
  todayStr: string,
  lastRunAt?: string | null,
): string[] {
  const dates = new Set<string>([todayStr]);
  const todayUtc = new Date(`${todayStr}T12:00:00Z`);

  const lastRunDateStr =
    lastRunAt && !isNaN(new Date(lastRunAt).getTime())
      ? getBrazilDateString(new Date(lastRunAt))
      : null;

  // 1. Always walk backwards across consecutive non-business days immediately preceding todayStr
  for (let offset = 1; offset <= 10; offset++) {
    const d = new Date(todayUtc.getTime() - offset * 86400000);
    const dStr = d.toISOString().slice(0, 10);
    if (lastRunDateStr && dStr <= lastRunDateStr) {
      break;
    }
    if (!isBusinessDay(d)) {
      dates.add(dStr);
    } else {
      break;
    }
  }

  // 2. If lastRunDateStr is present, also include any non-business days between lastRunDateStr and todayStr (up to 14 days)
  if (lastRunDateStr && lastRunDateStr < todayStr) {
    for (let offset = 1; offset <= 14; offset++) {
      const d = new Date(todayUtc.getTime() - offset * 86400000);
      const dStr = d.toISOString().slice(0, 10);
      if (dStr <= lastRunDateStr) break;
      if (!isBusinessDay(d)) {
        dates.add(dStr);
      }
    }
  }

  return Array.from(dates).sort();
}

function matchContactBirthdayForDates(
  bp: ContactInfo,
  targetDates: string[],
): { name: string; birthday: string | null; matchedDate: string } | null {
  for (const targetDate of targetDates) {
    const contact = (bp.ContactEmployees ?? []).find((item) =>
      [
        item.DateOfBirth,
        item.BirthDate,
        item.U_DataNasc,
        item.U_U_DataNasc,
        item.U_DataNascimento,
        item.U_U_DataNascimento,
      ].some((date) => matchesBirthdayOnDate(date, targetDate)),
    );
    if (contact) {
      return {
        name:
          contact.Name?.trim() ||
          `${contact.FirstName ?? ""} ${contact.LastName ?? ""}`.trim() ||
          bp.ContactPerson ||
          bp.CardName,
        birthday:
          contact.DateOfBirth ||
          contact.BirthDate ||
          contact.U_DataNasc ||
          contact.U_U_DataNasc ||
          contact.U_DataNascimento ||
          contact.U_U_DataNascimento ||
          null,
        matchedDate: targetDate,
      };
    }

    const headerBirthday =
      (bp.U_DataNasc as string | null | undefined) ||
      (bp.U_U_DataNasc as string | null | undefined) ||
      null;
    if (headerBirthday && matchesBirthdayOnDate(headerBirthday, targetDate)) {
      return {
        name: bp.ContactPerson || bp.CardName,
        birthday: headerBirthday,
        matchedDate: targetDate,
      };
    }
  }
  return null;
}

function matchCompanyAnniversaryForDates(
  anniversaryValue: unknown,
  targetDates: string[],
): string | null {
  for (const targetDate of targetDates) {
    if (matchesBirthdayOnDate(anniversaryValue, targetDate)) {
      return targetDate;
    }
  }
  return null;
}

export function isBlockedSubgroup(
  bp: ContactInfo,
  blockedSubgroups: string[],
): boolean {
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

const EXCLUDE_GROUP_PREFIX = "EXCLUDE_GROUP:";
const EXCLUDE_SUBGROUP_PREFIX = "EXCLUDE_SUBGROUP:";

export function parseOneOffAudienceFilters(rawEntries: string[] | null | undefined): {
  cardCodes: string[];
  excludedGroups: string[];
  excludedSubgroups: string[];
} {
  const cardCodes: string[] = [];
  const excludedGroups: string[] = [];
  const excludedSubgroups: string[] = [];

  for (const raw of rawEntries ?? []) {
    const entry = raw.trim();
    if (!entry) continue;
    if (entry.startsWith(EXCLUDE_GROUP_PREFIX)) {
      const g = entry.slice(EXCLUDE_GROUP_PREFIX.length).trim();
      if (g) excludedGroups.push(g);
    } else if (entry.startsWith(EXCLUDE_SUBGROUP_PREFIX)) {
      const sg = entry.slice(EXCLUDE_SUBGROUP_PREFIX.length).trim();
      if (sg) excludedSubgroups.push(sg);
    } else {
      cardCodes.push(entry);
    }
  }

  return {
    cardCodes: Array.from(new Set(cardCodes)).sort((a, b) => a.localeCompare(b)),
    excludedGroups: Array.from(new Set(excludedGroups)),
    excludedSubgroups: Array.from(new Set(excludedSubgroups)),
  };
}

export function isExcludedByCampaignFilter(
  bp: ContactInfo,
  excludedGroups: string[],
  excludedSubgroups: string[],
): boolean {
  if (excludedGroups.length > 0) {
    const groupCode = bp.GroupCode == null ? "" : String(bp.GroupCode).trim();
    if (excludedGroups.includes(groupCode)) return true;
  }
  if (excludedSubgroups.length > 0 && isBlockedSubgroup(bp, excludedSubgroups)) {
    return true;
  }
  return false;
}

function purchaseCutoff(today: string, inactivityDays: number): string {
  const date = new Date(`${today}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() - inactivityDays);
  return date.toISOString().slice(0, 10);
}

export class RelationshipProcessorService {
  /**
   * Generates a dry-run preview of a one-off campaign against live SAP Business Partners
   * without sending any messages.
   */
  static async previewOneOffCampaign(
    rawCardCodes: string[],
  ): Promise<OneOffCampaignPreviewResult> {
    const {
      cardCodes: uniqueCodes,
      excludedGroups,
      excludedSubgroups,
    } = parseOneOffAudienceFilters(rawCardCodes);

    const { data: rawSettings } = await supabaseAdmin
      .from("app_settings")
      .select("blocked_subgroups")
      .eq("id", 1)
      .maybeSingle();

    const blockedSubgroups =
      ((rawSettings as { blocked_subgroups?: string[] | null } | null)
        ?.blocked_subgroups ?? []);

    const customers = await listBusinessPartnerContacts("");
    const customerByCode = new Map(customers.map((bp) => [bp.CardCode, bp]));

    const notFoundCodes: string[] = [];
    const noConsentCodes: string[] = [];
    const invalidPhoneCodes: string[] = [];
    const blockedSubgroupCodes: string[] = [];
    const finalRecipients: Array<{
      cardCode: string;
      cardName: string;
      contactName: string;
    }> = [];
    let foundCount = 0;

    const evaluatePartner = (bp: ContactInfo) => {
      if (!bp.CardCode || !bp.CardName) return;
      if (
        isBlockedSubgroup(bp, blockedSubgroups) ||
        isExcludedByCampaignFilter(bp, excludedGroups, excludedSubgroups)
      ) {
        blockedSubgroupCodes.push(bp.CardCode);
        return;
      }

      const consent = hasExplicitSurveyConsent(bp.U_RecebePesquisa, "campaigns");
      if (!consent.allowed) {
        noConsentCodes.push(bp.CardCode);
        return;
      }

      const phoneCheck = validateAndFormatE164Mobile(pickPhone(bp));
      if (!phoneCheck.valid || !phoneCheck.e164) {
        invalidPhoneCodes.push(bp.CardCode);
        return;
      }

      finalRecipients.push({
        cardCode: bp.CardCode,
        cardName: bp.CardName,
        contactName: bp.ContactPerson || bp.CardName,
      });
    };

    if (uniqueCodes.length > 0) {
      for (const code of uniqueCodes) {
        const bp = customerByCode.get(code);
        if (!bp || !bp.CardCode || !bp.CardName) {
          notFoundCodes.push(code);
          continue;
        }
        foundCount += 1;
        evaluatePartner(bp);
      }
    } else {
      for (const bp of customers) {
        if (!bp.CardCode || !bp.CardName) continue;
        foundCount += 1;
        evaluatePartner(bp);
      }
    }

    return {
      informedCount: uniqueCodes.length > 0 ? uniqueCodes.length : foundCount,
      uniqueInformedCount: uniqueCodes.length > 0 ? uniqueCodes.length : foundCount,
      foundCount,
      notFoundCodes,
      noConsentCount: noConsentCodes.length,
      noConsentCodes: noConsentCodes.slice(0, 100),
      invalidPhoneCount: invalidPhoneCodes.length,
      invalidPhoneCodes: invalidPhoneCodes.slice(0, 100),
      blockedSubgroupCount: blockedSubgroupCodes.length,
      blockedSubgroupCodes: blockedSubgroupCodes.slice(0, 100),
      finalRecipientsCount: finalRecipients.length,
      finalRecipients: finalRecipients.slice(0, 200),
    };
  }

  static async processSchedule(
    schedule: RelationshipSchedule,
    currentEnv: string,
    baseUrl: string,
    options?: {
      now?: Date;
      maxDispatchesPerRun?: number | null;
    },
  ): Promise<ScheduleExecutionSummary> {
    const now = options?.now ?? new Date();
    const today = getBrazilDateString(now);
    const type = relationshipType(schedule.period);
    const category = type ? CATEGORY_BY_RELATIONSHIP[type] : "campaigns";

    const emptyExcluded = (): ScheduleExecutionExcludedCounts => ({
      noConsent: 0,
      invalidPhone: 0,
      blockedSubgroup: 0,
      notFoundInSap: 0,
    });

    const baseSummary = (
      overrides: Partial<ScheduleExecutionSummary>,
    ): ScheduleExecutionSummary => ({
      scheduleId: schedule.id,
      schedule: schedule.name,
      executedAt: now.toISOString(),
      category,
      eligible: 0,
      sent: 0,
      failed: 0,
      alreadySent: 0,
      remainingByLimit: 0,
      limitApplied: null,
      excluded: emptyExcluded(),
      ...overrides,
    });

    if (!type) {
      return baseSummary({ error: "Tipo de relacionamento inválido." });
    }

    const template = schedule.message_templates;
    if (!template || !isTemplateActive(template)) {
      return baseSummary({ error: "Modelo ausente ou inativo." });
    }
    if (
      getNormalizedCategory(template.type, template.name) !==
      getNormalizedCategory(type)
    ) {
      return baseSummary({ error: "Modelo incompatível com o agendamento." });
    }

    const { data: rawSettings, error: settingsError } = await supabaseAdmin
      .from("app_settings")
      .select("*")
      .eq("id", 1)
      .maybeSingle();
    if (settingsError) {
      throw new Error(`Falha ao carregar configurações: ${settingsError.message}`);
    }
    const settings = (rawSettings ?? {}) as RelationshipSettings;

    if (settings.auto_dispatch_paused === true) {
      return baseSummary({
        error: "Envios automáticos pausados globalmente nas configurações.",
      });
    }

    if (type === "winback" && settings.winback_enabled === false) {
      return baseSummary({ error: "Reativação pausada nas configurações." });
    }
    if (
      type === "company_anniversary" &&
      !settings.company_anniversary_field?.trim()
    ) {
      return baseSummary({
        error:
          "Configure em Configurações o campo SAP que contém a data de fundação da empresa.",
      });
    }

    const rawLimit =
      options?.maxDispatchesPerRun !== undefined
        ? options.maxDispatchesPerRun
        : (schedule.max_dispatches_per_run ??
          settings.max_dispatches_per_run ??
          null);
    const limitApplied =
      typeof rawLimit === "number" && rawLimit > 0 ? rawLimit : null;

    const customers = await listBusinessPartnerContacts(
      type === "company_anniversary"
        ? settings.company_anniversary_field || ""
        : "",
    );
    const customerByCode = new Map(customers.map((bp) => [bp.CardCode, bp]));
    const blockedSubgroups = settings.blocked_subgroups ?? [];
    const inactivityDays = Number(
      schedule.period.split(":")[2] ||
        settings.inactivity_days_threshold ||
        120,
    );

    const excluded = emptyExcluded();
    const targetDates =
      type === "customer_birthday" || type === "company_anniversary"
        ? getBirthdayTargetDates(today, schedule.last_run_at)
        : [today];

    type CandidateItem = {
      bp: ContactInfo;
      dispatchDate: string;
      contactName: string;
      invoiceDate: string | null;
      formattedDate: string;
    };

    const candidates: CandidateItem[] = [];
    let lastPurchaseByCustomer = new Map<
      string,
      { date: string; orders: number }
    >();

    const oneOffFilters =
      type === "one_off"
        ? parseOneOffAudienceFilters(schedule.audience_card_codes)
        : { cardCodes: [], excludedGroups: [], excludedSubgroups: [] };

    if (type === "winback") {
      const from = `${Number(today.slice(0, 4)) - 5}-01-01`;
      // Item 5: Obtain last purchase date and order count WITHOUT downloading DocumentLines
      lastPurchaseByCustomer = await getCustomerPurchaseSummaries({
        from,
        to: today,
      });

      const cutoff = purchaseCutoff(today, inactivityDays);
      const cooldownDays = Math.max(
        1,
        Number(settings.winback_cooldown_days || 30),
      );
      const cooldownFrom = purchaseCutoff(today, cooldownDays);
      const { data: recentlyContacted, error: recentError } =
        await supabaseAdmin
          .from("surveys")
          .select("card_code")
          .eq("dispatch_category", "winback")
          .eq("environment", currentEnv)
          .gte("created_at", `${cooldownFrom}T00:00:00Z`)
          .in("status", ["pending", "sent", "sent_email", "answered"]);
      if (recentError) {
        throw new Error(
          `Falha ao validar carência de reativação: ${recentError.message}`,
        );
      }
      const recentCodes = new Set(
        (recentlyContacted ?? []).map((item) => item.card_code as string),
      );
      const minOrders = Math.max(
        1,
        Number(settings.winback_min_historical_orders || 1),
      );

      for (const bp of customers) {
        const purchase = lastPurchaseByCustomer.get(bp.CardCode);
        if (
          purchase &&
          purchase.orders >= minOrders &&
          purchase.date <= cutoff &&
          !recentCodes.has(bp.CardCode)
        ) {
          candidates.push({
            bp,
            dispatchDate: today,
            contactName: bp.ContactPerson || bp.CardName,
            invoiceDate: purchase.date,
            formattedDate: formatLocalizedDate(purchase.date),
          });
        }
      }
    } else if (type === "customer_birthday") {
      for (const bp of customers) {
        const matched = matchContactBirthdayForDates(bp, targetDates);
        if (matched) {
          candidates.push({
            bp,
            dispatchDate: matched.matchedDate,
            contactName: matched.name,
            invoiceDate: null,
            formattedDate: formatLocalizedDate(matched.matchedDate),
          });
        }
      }
    } else if (type === "company_anniversary") {
      const field = settings.company_anniversary_field || "";
      for (const bp of customers) {
        const matchedDate = matchCompanyAnniversaryForDates(
          bp[field],
          targetDates,
        );
        if (matchedDate) {
          candidates.push({
            bp,
            dispatchDate: matchedDate,
            contactName: bp.ContactPerson || bp.CardName,
            invoiceDate: null,
            formattedDate: formatLocalizedDate(matchedDate),
          });
        }
      }
    } else {
      const codes = oneOffFilters.cardCodes;
      if (codes.length > 0) {
        for (const code of codes) {
          const bp = customerByCode.get(code);
          if (!bp || !bp.CardCode || !bp.CardName) {
            excluded.notFoundInSap += 1;
            continue;
          }
          candidates.push({
            bp,
            dispatchDate: today,
            contactName: bp.ContactPerson || bp.CardName,
            invoiceDate: null,
            formattedDate: formatLocalizedDate(today),
          });
        }
      } else {
        for (const bp of customers) {
          if (!bp.CardCode || !bp.CardName) continue;
          candidates.push({
            bp,
            dispatchDate: today,
            contactName: bp.ContactPerson || bp.CardName,
            invoiceDate: null,
            formattedDate: formatLocalizedDate(today),
          });
        }
      }
    }

    // Item 6: Predictable ordering by CardCode ascending
    candidates.sort((a, b) =>
      (a.bp.CardCode || "").localeCompare(b.bp.CardCode || ""),
    );

    type ValidatedRecipient = CandidateItem & {
      e164Phone: string;
    };

    const readyToSend: ValidatedRecipient[] = [];
    let alreadySent = 0;

    for (const candidate of candidates) {
      const { bp } = candidate;
      if (!bp.CardCode || !bp.CardName) {
        excluded.notFoundInSap += 1;
        continue;
      }
      if (
        isBlockedSubgroup(bp, blockedSubgroups) ||
        isExcludedByCampaignFilter(
          bp,
          oneOffFilters.excludedGroups,
          oneOffFilters.excludedSubgroups,
        )
      ) {
        excluded.blockedSubgroup += 1;
        continue;
      }

      const consent = hasExplicitSurveyConsent(bp.U_RecebePesquisa, category);
      if (!consent.allowed) {
        excluded.noConsent += 1;
        continue;
      }

      const phoneCheck = validateAndFormatE164Mobile(pickPhone(bp));
      if (!phoneCheck.valid || !phoneCheck.e164) {
        excluded.invalidPhone += 1;
        continue;
      }

      // Check existing dispatch for (schedule_id, card_code, dispatch_date, environment)
      const { data: existingRows } = await supabaseAdmin
        .from("surveys")
        .select("id, status")
        .eq("schedule_id", schedule.id)
        .eq("card_code", bp.CardCode)
        .eq("dispatch_date", candidate.dispatchDate)
        .eq("environment", currentEnv)
        .limit(1);

      if (existingRows && existingRows.length > 0) {
        alreadySent += 1;
        continue;
      }

      readyToSend.push({
        ...candidate,
        e164Phone: phoneCheck.e164,
      });
    }

    const eligible = readyToSend.length;
    const batchToProcess =
      limitApplied !== null ? readyToSend.slice(0, limitApplied) : readyToSend;
    const remainingByLimit = Math.max(0, eligible - batchToProcess.length);

    let sent = 0;
    let failed = 0;

    for (const item of batchToProcess) {
      const { bp, e164Phone, dispatchDate, contactName, invoiceDate, formattedDate } =
        item;

      // Preliminary rendered message before survey ID is generated
      const initialVariables = buildTemplateVariables({
        contactName,
        cardName: bp.CardName,
        docNum: null,
        formattedDate,
        baseUrl,
      });
      const initialRendered = renderTemplate(template.body, initialVariables);

      const { data: dispatchRow, error: insertError } = await supabaseAdmin
        .from("surveys")
        .insert({
          sap_doc_entry: null,
          sap_doc_num: null,
          card_code: bp.CardCode,
          card_name: bp.CardName,
          contact_name: contactName,
          phone: e164Phone,
          invoice_date: invoiceDate,
          invoice_total: null,
          template_id: template.id,
          rendered_message: initialRendered,
          status: "pending",
          environment: currentEnv,
          dispatch_category: category,
          schedule_id: schedule.id,
          dispatch_date: dispatchDate,
        })
        .select("id")
        .single();

      if (insertError?.code === "23505") {
        alreadySent += 1;
        continue;
      }
      if (insertError || !dispatchRow) {
        failed += 1;
        console.error(
          "[RelationshipProcessor] Não foi possível reservar o envio:",
          insertError?.message,
        );
        continue;
      }

      const variables = buildTemplateVariables({
        contactName,
        cardName: bp.CardName,
        docNum: null,
        formattedDate,
        surveyId: dispatchRow.id,
        baseUrl,
      });

      // Item 9: Always compute and store the final rendered text with filled variables
      const finalRenderedText = renderTemplate(template.body, variables);
      const sanitizedMensagem = finalRenderedText.replace(/[\r\n\t]+/g, " ").replace(/ {2,}/g, " ").trim();
      const templateFields = { ...variables, ...(sanitizedMensagem ? { mensagem: sanitizedMensagem } : {}) };

      try {
        let messageId: string;
        if (template.zenvia_template_id) {
          messageId = (
            await sendWhatsAppTemplate({
              to: e164Phone,
              templateId: template.zenvia_template_id,
              fields: templateFields,
            })
          ).id;
        } else {
          messageId = (
            await sendWhatsAppText({
              to: e164Phone,
              text: finalRenderedText,
            })
          ).id;
        }

        const { error: sentUpdateError } = await supabaseAdmin
          .from("surveys")
          .update({
            status: "sent",
            sent_at: now.toISOString(),
            zenvia_message_id: messageId,
            rendered_message: finalRenderedText,
          })
          .eq("id", dispatchRow.id)
          .eq("status", "pending");

        if (sentUpdateError) {
          console.error(
            `[RelationshipProcessor] Mensagem ${messageId} enviada, mas registro ${dispatchRow.id} ficou pendente:`,
            sentUpdateError.message,
          );
        }
        sent += 1;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        const { error: failedUpdateError } = await supabaseAdmin
          .from("surveys")
          .update({
            status: "failed",
            error_message: message,
            rendered_message: finalRenderedText,
          })
          .eq("id", dispatchRow.id)
          .eq("status", "pending");
        if (failedUpdateError) {
          console.error(
            "[RelationshipProcessor] Falha ao registrar erro de envio:",
            failedUpdateError.message,
          );
        }
        failed += 1;
        console.error(
          `[RelationshipProcessor] Falha ao enviar para ${bp.CardCode}:`,
          message,
        );
      }
    }

    const phoneSourceNote =
      type === "customer_birthday"
        ? "Data de nascimento lida de ContactEmployees (contato SAP), utilizando o telefone celular do Parceiro de Negócios (pickPhone(bp))."
        : undefined;

    return {
      scheduleId: schedule.id,
      schedule: schedule.name,
      executedAt: now.toISOString(),
      category,
      eligible,
      sent,
      failed,
      alreadySent,
      remainingByLimit,
      limitApplied,
      excluded,
      targetDates,
      ...(phoneSourceNote ? { phoneSourceNote } : {}),
    };
  }
}
