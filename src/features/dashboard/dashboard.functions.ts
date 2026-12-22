import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { getNormalizedCategory } from "@/features/templates/types";
import { listClosedInvoices } from "@/integrations/sap/sap-client.server";
import {
  extractSurveySequenceConfig,
  averageScore,
  isSequenceFinished,
  type SurveyAnswers,
} from "@/features/surveys/sequence";
import type {
  CategoryMetrics,
  DashboardCategoryKey,
  DashboardMetrics,
  RecurrenceConversionItem,
} from "./types";

interface RawSurveyRow {
  id: string;
  status: string;
  dispatch_category?: string | null;
  score: number | null;
  comment: string | null;
  answers?: SurveyAnswers | null;
  sent_at: string | null;
  answered_at: string | null;
  created_at: string;
  card_code: string;
  card_name: string | null;
  sap_doc_entry: number | null;
  sap_doc_num: number | null;
  invoice_date: string | null;
  invoice_total: number | null;
  rendered_message: string | null;
  audience_type?: string | null;
  message_templates?: {
    id: string;
    name: string;
    type?: string | null;
    audience_type?: string | null;
  } | null;
}

interface PurchaseEvent {
  docEntry: number;
  docNum: number | null;
  dateStr: string;
  timestamp: number;
  total: number;
}

function classifySurveyCategory(s: RawSurveyRow): DashboardCategoryKey {
  if (
    s.audience_type === "supplier" ||
    s.dispatch_category === "nps_supplier" ||
    s.message_templates?.audience_type === "supplier"
  ) {
    return "nps_supplier";
  }
  if (s.dispatch_category === "winback") return "winback";
  if (s.dispatch_category === "birthday") return "birthday";
  if (s.dispatch_category === "campaigns") return "campaigns";
  const tplName = s.message_templates?.name || "";
  const tplType = s.message_templates?.type || "";
  const cat = getNormalizedCategory(tplType, tplName);

  if (
    tplType.toLowerCase().includes("fornecedor") ||
    tplName.toLowerCase().includes("[fornecedor]")
  ) {
    return "nps_supplier";
  }
  if (cat === "reativacao") return "winback";
  if (cat === "aniversario_cliente" || cat === "aniversario_empresa") return "birthday";
  if (cat === "pontual") return "campaigns";

  const combinedText = `${tplName} ${s.rendered_message || ""}`.toLowerCase();
  if (
    combinedText.includes("[reativa") ||
    combinedText.includes("sentimos sua falta") ||
    combinedText.includes("dias sem compra")
  ) {
    return "winback";
  }
  if (
    combinedText.includes("[anivers") ||
    combinedText.includes("feliz aniversário") ||
    combinedText.includes("feliz aniversario") ||
    combinedText.includes("aniversário da")
  ) {
    return "birthday";
  }
  if (combinedText.includes("[pontual]") || combinedText.includes("[campanha]")) {
    return "campaigns";
  }

  return "nps";
}

function extractLinkClicks(comment: string | null | undefined): number {
  if (!comment) return 0;
  const match = comment.match(/\[CLIQUES LINK:\s*(\d+)\]/i);
  return match ? parseInt(match[1], 10) || 0 : 0;
}

const CATEGORY_LABELS: Record<DashboardCategoryKey, string> = {
  nps: "NPS Cliente (Pesquisa de Satisfação)",
  nps_supplier: "NPS Fornecedor (Pedidos de Compra)",
  winback: "Dias sem Comprar (Reativação)",
  birthday: "Mensagens de Aniversário",
  campaigns: "Outras Campanhas",
};

export const getDashboardMetrics = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }): Promise<DashboardMetrics> => {
    const { supabase } = context;

    const { data: settings } = await supabase
      .from("app_settings")
      .select("*")
      .eq("id", 1)
      .maybeSingle();
    const currentEnv = settings?.current_environment || "test";
    const sequenceConfig = extractSurveySequenceConfig(
      (settings ?? null) as Record<string, unknown> | null,
      "customer",
    );
    const supplierSequenceConfig = extractSurveySequenceConfig(
      (settings ?? null) as Record<string, unknown> | null,
      "supplier",
    );

    let all: RawSurveyRow[] = [];
    let page = 0;
    const pageSize = 1000;

    while (true) {
      let { data: chunk, error } = await supabase
        .from("surveys")
        .select("*, message_templates(id, name, type)")
        .eq("environment", currentEnv)
        .range(page * pageSize, (page + 1) * pageSize - 1);

      if (error) {
        const fallback = await supabase
          .from("surveys")
          .select(
            "id, status, score, comment, sent_at, answered_at, created_at, card_code, card_name, sap_doc_entry, sap_doc_num, invoice_date, invoice_total, rendered_message, message_templates(id, name, type)",
          )
          .eq("environment", currentEnv)
          .range(page * pageSize, (page + 1) * pageSize - 1);
        chunk = fallback.data as never;
        error = fallback.error;
      }

      if (error) {
        console.error("[Dashboard Server] Erro ao buscar dados:", error.message);
        throw new Error("Falha ao calcular métricas do dashboard.");
      }

      if (!chunk || chunk.length === 0) break;
      all = all.concat(chunk as unknown as RawSurveyRow[]);
      if (chunk.length < pageSize) break;
      page++;
    }

    const bucketed: Record<DashboardCategoryKey, RawSurveyRow[]> = {
      nps: [],
      nps_supplier: [],
      winback: [],
      birthday: [],
      campaigns: [],
    };

    for (const s of all) {
      const catKey = classifySurveyCategory(s);
      bucketed[catKey].push(s);
    }

    // Item 11: Read click events from dedicated campaign_click_events table (excluding automated link previews),
    // while keeping legacy [CLIQUES LINK: N] counters in `comment` readable for historical records.
    const clickEventsBySurveyId = new Map<string, { count: number; latestClickedAt: string }>();
    try {
      const { data: clickRows, error: clickErr } = await supabase
        .from("campaign_click_events")
        .select("survey_id, clicked_at, is_automated_preview")
        .eq("is_automated_preview", false);

      if (!clickErr && Array.isArray(clickRows)) {
        for (const row of clickRows) {
          if (!row.survey_id) continue;
          const prev = clickEventsBySurveyId.get(row.survey_id);
          if (!prev) {
            clickEventsBySurveyId.set(row.survey_id, {
              count: 1,
              latestClickedAt: row.clicked_at,
            });
          } else {
            prev.count += 1;
            if (row.clicked_at > prev.latestClickedAt) {
              prev.latestClickedAt = row.clicked_at;
            }
          }
        }
      }
    } catch {
      // Fallback gracefully to legacy comment counters if migration is not applied yet
    }

    const getSurveyTotalClicks = (s: RawSurveyRow): number => {
      const eventClicks = clickEventsBySurveyId.get(s.id)?.count ?? 0;
      const legacyClicks = extractLinkClicks(s.comment);
      return eventClicks + legacyClicks;
    };

    // Build per-client purchase history ONLY for "Dias sem Comprar" (winback) to ensure instant loading
    const purchasesByClient = new Map<string, Map<number, PurchaseEvent>>();

    const registerPurchase = (
      cardCode: string | null | undefined,
      docEntry: number | null | undefined,
      docNum: number | null | undefined,
      dateRaw: string | null | undefined,
      totalRaw: number | null | undefined,
    ) => {
      if (!cardCode || !docEntry || docEntry <= 0) return;
      const cleanDate = (dateRaw || "").slice(0, 10);
      if (!cleanDate) return;
      const ts = new Date(`${cleanDate}T23:59:59Z`).getTime();
      if (!Number.isFinite(ts)) return;

      let clientMap = purchasesByClient.get(cardCode);
      if (!clientMap) {
        clientMap = new Map<number, PurchaseEvent>();
        purchasesByClient.set(cardCode, clientMap);
      }
      if (!clientMap.has(docEntry)) {
        clientMap.set(docEntry, {
          docEntry,
          docNum: docNum ?? docEntry,
          dateStr: cleanDate,
          timestamp: ts,
          total: Number(totalRaw ?? 0),
        });
      }
    };

    const hasSentWinback = bucketed.winback.some(
      (s) => s.status === "sent" || s.status === "sent_email" || s.status === "answered",
    );

    if (hasSentWinback) {
      for (const s of all) {
        registerPurchase(
          s.card_code,
          s.sap_doc_entry,
          s.sap_doc_num,
          s.invoice_date || s.created_at,
          s.invoice_total,
        );
      }

      try {
        const todayIso = new Date().toISOString().slice(0, 10);
        const sixtyDaysAgoIso = new Date(Date.now() - 60 * 24 * 3600 * 1000)
          .toISOString()
          .slice(0, 10);

        const sapInvoices = await Promise.race([
          listClosedInvoices({ from: sixtyDaysAgoIso, to: todayIso }),
          new Promise<null>((resolve) => setTimeout(() => resolve(null), 1500)),
        ]);

        if (Array.isArray(sapInvoices)) {
          for (const inv of sapInvoices) {
            registerPurchase(
              inv.CardCode,
              inv.DocEntry,
              inv.SequenceSerial ?? inv.DocNum,
              inv.DocDate,
              inv.DocTotal,
            );
          }
        }
      } catch {
        // Fail-safe: use local purchase records if SAP is temporarily unreachable
      }
    }

    const brazilToday = new Intl.DateTimeFormat("en-CA", {
      timeZone: "America/Belem",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date());

    const buildCategoryMetrics = (
      category: DashboardCategoryKey,
      items: RawSurveyRow[],
    ): CategoryMetrics => {
      const catSeqConfig =
        category === "nps_supplier" ? supplierSequenceConfig : sequenceConfig;
      const total = items.length;
      const scores = items
        .filter((s) => s.score != null && typeof s.score === "number")
        .map((s) => s.score!);
      const answered =
        scores.length +
        items.filter((s) => s.score == null && isSequenceFinished(s.answers, catSeqConfig)).length;
      const questionAverages = catSeqConfig.questions.map((q) => {
        const values = items
          .map((s) => s.answers?.[q.key])
          .filter((n): n is number => typeof n === "number");
        return { label: q.label, average: averageScore(values), count: values.length };
      });
      let linkClicksTotal = 0;
      let linkClicksUnique = 0;
      for (const s of items) {
        const sClicks = getSurveyTotalClicks(s);
        if (sClicks > 0) {
          linkClicksTotal += sClicks;
          linkClicksUnique += 1;
        }
      }
      const interacted = items.filter(
        (s) =>
          getSurveyTotalClicks(s) > 0 ||
          s.score != null ||
          (s.comment && s.comment.trim().length > 0),
      ).length;
      const failed = items.filter((s) => s.status === "failed").length;
      const pending = items.filter((s) => s.status === "pending").length;
      const sentItems = items.filter(
        (s) => s.status === "sent" || s.status === "sent_email" || s.status === "answered",
      );
      const sent = sentItems.length;

      const promoters = scores.filter((n) => n >= 9).length;
      const neuters = scores.filter((n) => n === 7 || n === 8).length;
      const detractors = scores.filter((n) => n <= 6).length;
      const nps =
        scores.length > 0 ? Math.round(((promoters - detractors) / scores.length) * 100) : null;

      const sentToday = sentItems.filter((s) => {
        if (!s.sent_at) return false;
        const sentDateStr = new Intl.DateTimeFormat("en-CA", {
          timeZone: "America/Belem",
          year: "numeric",
          month: "2-digit",
          day: "2-digit",
        }).format(new Date(s.sent_at));
        return sentDateStr === brazilToday;
      }).length;

      const currentYearMonth = brazilToday.slice(0, 7); // "YYYY-MM"
      const currentDayOfMonth = Number(brazilToday.slice(8, 10)) || 1;
      const currentMonthNum = brazilToday.slice(5, 7);

      const currentMonthMap: Record<string, number> = {};
      for (let d = 1; d <= currentDayOfMonth; d++) {
        const dayLabel = `${String(d).padStart(2, "0")}/${currentMonthNum}`;
        currentMonthMap[dayLabel] = 0;
      }

      // All 12 months of the current year (Ano Vigente) for the Monthly Bar Chart
      const generalMonthMap: Record<string, number> = {};
      const monthNames = [
        "Jan",
        "Fev",
        "Mar",
        "Abr",
        "Mai",
        "Jun",
        "Jul",
        "Ago",
        "Set",
        "Out",
        "Nov",
        "Dez",
      ];
      const [curY] = currentYearMonth.split("-").map(Number);
      for (let mIdx = 0; mIdx < 12; mIdx++) {
        generalMonthMap[monthNames[mIdx]] = 0;
      }

      let sentCurrentMonth = 0;
      for (const s of sentItems) {
        const rawDate = s.sent_at || s.created_at;
        if (!rawDate) continue;
        const dt = new Date(rawDate);
        const brDateStr = new Intl.DateTimeFormat("en-CA", {
          timeZone: "America/Belem",
          year: "numeric",
          month: "2-digit",
          day: "2-digit",
        }).format(dt);

        if (brDateStr.slice(0, 7) === currentYearMonth) {
          sentCurrentMonth++;
          const dayLabel = `${brDateStr.slice(8, 10)}/${currentMonthNum}`;
          currentMonthMap[dayLabel] = (currentMonthMap[dayLabel] || 0) + 1;
        }

        const [y, m] = brDateStr.slice(0, 7).split("-").map(Number);
        if (y === curY && m >= 1 && m <= 12) {
          const mLabel = monthNames[m - 1];
          generalMonthMap[mLabel] = (generalMonthMap[mLabel] || 0) + 1;
        }
      }

      const currentMonthSentChart = Object.keys(currentMonthMap).map((date) => ({
        date,
        Envios: currentMonthMap[date],
      }));

      const generalSentChart = Object.keys(generalMonthMap).map((period) => ({
        period,
        Envios: generalMonthMap[period],
      }));

      const responseRate = sent > 0 ? Math.round((answered / sent) * 100) : 0;

      // Calculate Recurrence ONLY for "winback" ("Dias sem Comprar"):
      // Checks whether the client's purchase date in SAP changed since the WhatsApp message was sent
      let recurrenceClientsCount = 0;
      let recurrenceOrdersCount = 0;
      let recurrenceRevenue = 0;
      const recentRecurrences: RecurrenceConversionItem[] = [];
      const newPurchasesByDay: Record<string, number> = {};

      if (category === "winback") {
        for (const s of sentItems) {
          const sentIso = s.sent_at || s.created_at;
          if (!sentIso || !s.card_code) continue;
          const sentDateStr = sentIso.slice(0, 10);
          const previousPurchaseDateStr = (s.invoice_date || "").slice(0, 10);
          const sentTs = new Date(sentIso).getTime();

          const clientPurchases = purchasesByClient.get(s.card_code);
          if (!clientPurchases) continue;

          // A purchase counts as recurrence if its SAP purchase date changed (is newer than
          // the previous purchase date AND occurred on or after the day the winback WhatsApp was sent)
          const subsequentPurchases = Array.from(clientPurchases.values())
            .filter(
              (p) =>
                p.docEntry !== s.sap_doc_entry &&
                p.dateStr >= sentDateStr &&
                (!previousPurchaseDateStr || p.dateStr > previousPurchaseDateStr),
            )
            .sort((a, b) => a.timestamp - b.timestamp);

          if (subsequentPurchases.length > 0) {
            recurrenceClientsCount++;
            recurrenceOrdersCount += subsequentPurchases.length;
            for (const sp of subsequentPurchases) {
              recurrenceRevenue += sp.total;
              const purchaseDayBR = new Date(`${sp.dateStr}T12:00:00Z`).toLocaleDateString(
                "pt-BR",
                {
                  timeZone: "America/Belem",
                  day: "2-digit",
                  month: "2-digit",
                },
              );
              newPurchasesByDay[purchaseDayBR] = (newPurchasesByDay[purchaseDayBR] || 0) + 1;
            }

            const firstNew = subsequentPurchases[0];
            const diffDays = Math.max(
              0,
              Math.round((firstNew.timestamp - sentTs) / (1000 * 60 * 60 * 24)),
            );

            recentRecurrences.push({
              surveyId: s.id,
              cardCode: s.card_code,
              cardName: s.card_name || s.card_code,
              sentAt: sentIso,
              newDocNum: firstNew.docNum,
              newInvoiceDate: firstNew.dateStr,
              newInvoiceTotal: firstNew.total,
              daysToPurchase: diffDays,
            });
          }
        }
      }

      recentRecurrences.sort((a, b) => b.newInvoiceDate.localeCompare(a.newInvoiceDate));
      const recurrenceRate = sent > 0 ? Math.round((recurrenceClientsCount / sent) * 100) : 0;

      // 1. Score distribution (0 to 10)
      const distributionMap: Record<number, number> = {};
      for (let i = 0; i <= 10; i++) distributionMap[i] = 0;
      scores.forEach((s) => {
        distributionMap[s] = (distributionMap[s] || 0) + 1;
      });
      const scoreDistribution = Object.keys(distributionMap).map((k) => ({
        score: k,
        Quantidade: distributionMap[Number(k)],
      }));

      // 2. NPS categories split
      const npsCategories = [
        { name: "Promotores (9-10)", value: promoters, color: "#10b981" },
        { name: "Neutros (7-8)", value: neuters, color: "#f59e0b" },
        { name: "Detratores (0-6)", value: detractors, color: "#ef4444" },
      ].filter((c) => c.value > 0);

      // 3. Timeline data (last 15 days in America/Belem)
      const timelineMap: Record<string, { sent: number; answered: number; newPurchases: number }> =
        {};
      for (let i = 14; i >= 0; i--) {
        const d = new Date();
        d.setDate(d.getDate() - i);
        const dayStr = d.toLocaleDateString("pt-BR", {
          timeZone: "America/Belem",
          day: "2-digit",
          month: "2-digit",
        });
        timelineMap[dayStr] = {
          sent: 0,
          answered: 0,
          newPurchases: newPurchasesByDay[dayStr] || 0,
        };
      }

      items.forEach((s) => {
        if (s.sent_at) {
          const sentDate = new Date(s.sent_at);
          const sentDayStr = sentDate.toLocaleDateString("pt-BR", {
            timeZone: "America/Belem",
            day: "2-digit",
            month: "2-digit",
          });
          if (timelineMap[sentDayStr]) {
            timelineMap[sentDayStr].sent++;
          }
        }

        const hasInteraction =
          category === "nps" || category === "nps_supplier"
            ? typeof s.score === "number" || isSequenceFinished(s.answers, catSeqConfig)
            : getSurveyTotalClicks(s) > 0 ||
              s.score != null ||
              Boolean(s.comment && s.comment.trim().length > 0);

        if (hasInteraction) {
          const clickEventDate = clickEventsBySurveyId.get(s.id)?.latestClickedAt;
          const answerSourceDate = s.answered_at || clickEventDate || s.sent_at;
          if (answerSourceDate) {
            const ansDate = new Date(answerSourceDate);
            const ansDayStr = ansDate.toLocaleDateString("pt-BR", {
              timeZone: "America/Belem",
              day: "2-digit",
              month: "2-digit",
            });
            if (timelineMap[ansDayStr]) {
              timelineMap[ansDayStr].answered++;
            }
          }
        }
      });

      const timelineData = Object.keys(timelineMap).map((key) => ({
        date: key,
        Enviadas: timelineMap[key].sent,
        Respondidas: timelineMap[key].answered,
        ComprasNovas: timelineMap[key].newPurchases,
      }));

      return {
        category,
        label: CATEGORY_LABELS[category],
        total,
        sent,
        answered,
        interacted,
        linkClicksTotal,
        linkClicksUnique,
        failed,
        pending,
        nps,
        promoters,
        neuters,
        detractors,
        sentToday,
        sentCurrentMonth,
        responseRate,
        recurrenceClientsCount,
        recurrenceOrdersCount,
        recurrenceRevenue,
        recurrenceRate,
        recentRecurrences: recentRecurrences.slice(0, 15),
        questionAverages,
        scoreDistribution,
        npsCategories,
        timelineData,
        currentMonthSentChart,
        generalSentChart,
      };
    };

    const categories: Record<DashboardCategoryKey, CategoryMetrics> = {
      nps: buildCategoryMetrics("nps", bucketed.nps),
      nps_supplier: buildCategoryMetrics("nps_supplier", bucketed.nps_supplier),
      winback: buildCategoryMetrics("winback", bucketed.winback),
      birthday: buildCategoryMetrics("birthday", bucketed.birthday),
      campaigns: buildCategoryMetrics("campaigns", bucketed.campaigns),
    };

    return {
      ...categories.nps,
      categories,
    };
  });
