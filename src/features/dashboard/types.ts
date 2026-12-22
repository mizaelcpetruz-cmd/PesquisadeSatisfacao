export type DashboardCategoryKey = "nps" | "nps_supplier" | "winback" | "birthday" | "campaigns";

export interface RecurrenceConversionItem {
  surveyId: string;
  cardCode: string;
  cardName: string;
  sentAt: string;
  newDocNum: number | null;
  newInvoiceDate: string;
  newInvoiceTotal: number;
  daysToPurchase: number;
}

export interface CategoryMetrics {
  category: DashboardCategoryKey;
  label: string;
  total: number;
  sent: number;
  answered: number;
  interacted: number;
  linkClicksTotal: number;
  linkClicksUnique: number;
  failed: number;
  pending: number;
  nps: number | null;
  promoters: number;
  neuters: number;
  detractors: number;
  sentToday: number;
  sentCurrentMonth: number;
  responseRate: number;
  // Recurrence / New Purchase after message metrics
  recurrenceClientsCount: number;
  recurrenceOrdersCount: number;
  recurrenceRevenue: number;
  recurrenceRate: number;
  recentRecurrences: RecurrenceConversionItem[];
  questionAverages: Array<{ label: string; average: number | null; count: number }>;
  scoreDistribution: Array<{ score: string; Quantidade: number }>;
  npsCategories: Array<{ name: string; value: number; color: string }>;
  timelineData: Array<{
    date: string;
    Enviadas: number;
    Respondidas: number;
    ComprasNovas: number;
  }>;
  currentMonthSentChart: Array<{ date: string; Envios: number }>;
  generalSentChart: Array<{ period: string; Envios: number }>;
}

export interface DashboardMetrics extends CategoryMetrics {
  categories: Record<DashboardCategoryKey, CategoryMetrics>;
}
