import {
  DEFAULT_SUPPLIER_SURVEY_SEQUENCE_CONFIG,
  DEFAULT_SURVEY_SEQUENCE_CONFIG,
  isSequenceFinished,
  type SurveyAnswers,
  type SurveySequenceConfig,
} from "./sequence";

export interface SurveyRecord {
  id: string;
  created_at: string;
  sap_doc_entry: number | null;
  sap_doc_num: number | null;
  card_code: string | null;
  card_name: string | null;
  contact_name: string | null;
  phone: string | null;
  email: string | null;
  invoice_date: string | null;
  invoice_total: number | null;
  status: "pending" | "sent" | "sent_email" | "answered" | "failed";
  score: number | null;
  comment: string | null;
  answers?: SurveyAnswers | null;
  error_message: string | null;
  salesperson_name: string | null;
  bpl_id?: number | null;
  bpl_name?: string | null;
  environment: "test" | "production";
  dispatch_category?: SurveyDispatchCategory | null;
  audience_type?: "customer" | "supplier" | string | null;
  sent_at: string | null;
  answered_at: string | null;
  retry_count?: number;
  rendered_message?: string | null;
  message_templates?: {
    id: string;
    name: string;
    type?: string | null;
  } | null;
}

export function isSurveyAnswered(
  s: SurveyRecord,
  sequenceConfig?: SurveySequenceConfig,
): boolean {
  if (s.status !== "answered") return false;
  if (s.score != null) return true;
  const effectiveConfig =
    sequenceConfig ??
    (getSurveyAudience(s) === "supplier"
      ? DEFAULT_SUPPLIER_SURVEY_SEQUENCE_CONFIG
      : DEFAULT_SURVEY_SEQUENCE_CONFIG);
  return isSequenceFinished(s.answers, effectiveConfig);
}

export function isTestSurvey(s: Pick<SurveyRecord, "environment" | "card_code">): boolean {
  return s.environment === "test" || (s.card_code ?? "").toUpperCase().startsWith("TESTE");
}

export type SurveyDispatchCategory =
  | "nps"
  | "nps_supplier"
  | "winback"
  | "birthday"
  | "campaigns";

export function getSurveyAudience(s: {
  audience_type?: string | null;
  dispatch_category?: string | null;
  card_code?: string | null;
  message_templates?: { name?: string | null; type?: string | null; audience_type?: string | null } | null;
}): "customer" | "supplier" {
  if (s.audience_type === "supplier" || s.dispatch_category === "nps_supplier") {
    return "supplier";
  }
  if ((s.card_code ?? "").toUpperCase().includes("FORNECEDOR")) {
    return "supplier";
  }
  if (s.message_templates?.audience_type === "supplier") return "supplier";
  const tplType = (s.message_templates?.type || "").toLowerCase();
  const tplName = (s.message_templates?.name || "").toLowerCase();
  if (
    tplType.includes("fornecedor") ||
    tplType.includes("supplier") ||
    tplName.includes("fornecedor") ||
    tplName.includes("supplier")
  ) {
    return "supplier";
  }
  return "customer";
}

export function getSurveyDispatchCategory(s: SurveyRecord): SurveyDispatchCategory {
  if (
    s.dispatch_category === "winback" ||
    s.dispatch_category === "birthday" ||
    s.dispatch_category === "campaigns" ||
    s.dispatch_category === "nps_supplier" ||
    s.dispatch_category === "nps"
  ) {
    return s.dispatch_category;
  }
  if (getSurveyAudience(s) === "supplier") {
    return "nps_supplier";
  }
  const tplName = (s.message_templates?.name || "").toLowerCase();
  const tplType = (s.message_templates?.type || "").toLowerCase();
  const combined = `${tplName} ${(s.rendered_message || "").toLowerCase()}`;

  if (
    tplType.includes("reativacao") ||
    combined.includes("[reativa") ||
    combined.includes("sentimos sua falta") ||
    combined.includes("dias sem compra")
  ) {
    return "winback";
  }
  if (
    tplType.includes("aniversario") ||
    combined.includes("[anivers") ||
    combined.includes("feliz aniversário") ||
    combined.includes("feliz aniversario") ||
    combined.includes("aniversário da")
  ) {
    return "birthday";
  }
  if (
    tplType.includes("pontual") ||
    combined.includes("[pontual]") ||
    combined.includes("[campanha]")
  ) {
    return "campaigns";
  }
  return "nps";
}

export function getSurveyDispatchCategoryLabel(cat: SurveyDispatchCategory): string {
  if (cat === "nps_supplier") return "🏭 NPS Fornecedor";
  if (cat === "winback") return "🔄 Dias sem Comprar";
  if (cat === "birthday") return "🎂 Aniversário";
  if (cat === "campaigns") return "💬 Outras Campanhas";
  return "📊 Pesquisa NPS";
}

export function getSurveyDispatchCategoryPlainLabel(cat: SurveyDispatchCategory): string {
  if (cat === "nps_supplier") return "NPS Fornecedor";
  if (cat === "winback") return "Dias sem Comprar";
  if (cat === "birthday") return "Aniversário";
  if (cat === "campaigns") return "Outras Campanhas";
  return "Pesquisa NPS";
}

export function formatPhoneForCsv(phone?: string | null): string {
  const raw = (phone ?? "").trim();
  if (!raw) return "";
  const digits = raw.replace(/\D/g, "");
  if (digits.length === 13 && digits.startsWith("55")) {
    return `+55 (${digits.slice(2, 4)}) ${digits.slice(4, 9)}-${digits.slice(9)}`;
  }
  if (digits.length === 12 && digits.startsWith("55")) {
    return `+55 (${digits.slice(2, 4)}) ${digits.slice(4, 8)}-${digits.slice(8)}`;
  }
  if (digits.length === 11) {
    return `(${digits.slice(0, 2)}) ${digits.slice(2, 7)}-${digits.slice(7)}`;
  }
  if (digits.length === 10) {
    return `(${digits.slice(0, 2)}) ${digits.slice(2, 6)}-${digits.slice(6)}`;
  }
  return raw;
}

export interface StalePendingSurveyItem {
  id: string;
  created_at: string;
  updated_at: string;
  card_code: string | null;
  card_name: string | null;
  contact_name: string | null;
  sap_doc_num: number | null;
  dispatch_category: SurveyDispatchCategory;
  zenvia_message_id: string | null;
  webhookStatus: string | null;
  rendered_message: string | null;
}
