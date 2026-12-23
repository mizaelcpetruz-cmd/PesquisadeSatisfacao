import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { supabase } from "@/integrations/supabase/client";
import {
  logCsvExport,
  resendSurvey,
  syncClientContactFromSap,
  syncAllFailedContactsFromSap,
  listStalePendingSurveys,
  resolveStalePendingSurvey,
} from "../surveys.functions";
import { SurveysTable } from "./SurveysTable";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Download,
  Search,
  RotateCcw,
  Loader2,
  Filter,
  CalendarSearch,
  RefreshCw,
  AlertTriangle,
  CheckCircle2,
} from "lucide-react";
import { toast } from "sonner";
import {
  getBrazilDateString,
  getISOWeekString,
  resolveDateRange,
  formatLocalizedDateTime,
  type Granularity,
} from "@/core/utils/date.utils";
import {
  getSurveyAudience,
  getSurveyDispatchCategory,
  getSurveyDispatchCategoryLabel,
  getSurveyDispatchCategoryPlainLabel,
  formatPhoneForCsv,
  isSurveyAnswered,
  isTestSurvey,
  type SurveyDispatchCategory,
  type SurveyRecord,
  type StalePendingSurveyItem,
} from "../types";
import {
  DEFAULT_SUPPLIER_SURVEY_SEQUENCE_CONFIG,
  DEFAULT_SURVEY_SEQUENCE_CONFIG,
  averageScore,
  extractSurveySequenceConfig,
  scoredAnswers,
} from "../sequence";

export function SurveysView() {
  const [hasFiltered, setHasFiltered] = useState(true);
  const [statusTab, setStatusTab] = useState("all");

  // Date Filter State
  const [granularity, setGranularity] = useState<Granularity | "all">("day");
  const [day, setDay] = useState(() => getBrazilDateString());
  const [week, setWeek] = useState(() => getISOWeekString());
  const [month, setMonth] = useState(() => getBrazilDateString().slice(0, 7));
  const [year, setYear] = useState(() => getBrazilDateString().slice(0, 4));
  const [from, setFrom] = useState(() => getBrazilDateString());
  const [to, setTo] = useState(() => getBrazilDateString());

  // Search, Branch, Category and Origin Filter State
  const [draftSearch, setDraftSearch] = useState("");
  const [draftBplFilter, setDraftBplFilter] = useState("all");
  const [draftCategoryFilter, setDraftCategoryFilter] = useState<"all" | SurveyDispatchCategory>(
    "all",
  );
  const [draftOriginFilter, setDraftOriginFilter] = useState<"all" | "production" | "test">("all");

  const [appliedFilters, setAppliedFilters] = useState<{
    granularity: Granularity | "all";
    range: { from: string; to: string } | null;
    search: string;
    bplFilter: string;
    categoryFilter: "all" | SurveyDispatchCategory;
    originFilter: "all" | "production" | "test";
  }>(() => ({
    granularity: "day",
    range: resolveDateRange("day", getBrazilDateString()),
    search: "",
    bplFilter: "all",
    categoryFilter: "all",
    originFilter: "all",
  }));

  const [resendingId, setResendingId] = useState<string | null>(null);
  const [syncingCardCode, setSyncingCardCode] = useState<string | null>(null);
  const [isSyncingAllFailed, setIsSyncingAllFailed] = useState(false);
  const [resolvingPendingId, setResolvingPendingId] = useState<string | null>(null);

  const logExportFn = useServerFn(logCsvExport);
  const resendSurveyFn = useServerFn(resendSurvey);
  const syncContactFn = useServerFn(syncClientContactFromSap);
  const syncAllFailedContactsFn = useServerFn(syncAllFailedContactsFromSap);
  const listStalePendingFn = useServerFn(listStalePendingSurveys);
  const resolveStalePendingFn = useServerFn(resolveStalePendingSurvey);

  const {
    data: stalePendingData,
    refetch: refetchStalePending,
  } = useQuery({
    queryKey: ["stale-pending-surveys"],
    queryFn: async () => {
      return await listStalePendingFn();
    },
  });

  const handleResolveStalePending = async (
    surveyId: string,
    resolution: "mark_sent" | "release_for_retry",
  ) => {
    setResolvingPendingId(surveyId);
    try {
      await resolveStalePendingFn({ data: { surveyId, resolution } });
      toast.success(
        resolution === "mark_sent"
          ? "Registro marcado como enviado com sucesso!"
          : "Registro liberado para nova tentativa!",
      );
      refetchStalePending();
      refetch();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Erro ao resolver registro pendente.";
      toast.error(msg);
    } finally {
      setResolvingPendingId(null);
    }
  };

  const handleResend = async (surveyId: string) => {
    setResendingId(surveyId);
    try {
      const res = await resendSurveyFn({ data: { surveyId } });
      toast.success(`Pesquisa reenviada com sucesso para ${res.phone}!`);
      refetch();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Falha ao reenviar pesquisa.";
      toast.error(msg);
      refetch();
    } finally {
      setResendingId(null);
    }
  };

  const handleRefreshContact = async (cardCode: string) => {
    setSyncingCardCode(cardCode);
    try {
      const res = await syncContactFn({ data: { cardCode } });
      toast.success(
        `Contato atualizado do SAP (${res.phone || "sem celular"}). Todas as pesquisas deste cliente foram sincronizadas!`,
      );
      refetch();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Falha ao sincronizar contato do SAP";
      toast.error(msg);
    } finally {
      setSyncingCardCode(null);
    }
  };

  const handleSyncAllFailed = async () => {
    const failedCards = Array.from(
      new Set(
        dateAndSearchFiltered
          .filter((s) => s.status === "failed")
          .map((s) => s.card_code)
          .filter(Boolean),
      ),
    ) as string[];

    setIsSyncingAllFailed(true);
    try {
      const res = await syncAllFailedContactsFn({
        data: { cardCodes: failedCards.length > 0 ? failedCards : undefined },
      });
      if (res.updated > 0) {
        toast.success(
          `${res.updated} clientes consultados no SAP e números atualizados em todas as vendas!`,
        );
      } else {
        toast.info("Nenhum cliente com falha para atualizar do SAP.");
      }
      refetch();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Falha ao buscar contatos do SAP.";
      toast.error(msg);
    } finally {
      setIsSyncingAllFailed(false);
    }
  };

  // 1. Fetch Environment, Sequence Config & Surveys from Supabase (includes test dispatches so operator sees what was a test)
  const {
    data: surveysData,
    isLoading,
    refetch,
    isFetching,
  } = useQuery({
    queryKey: ["surveys-list"],
    queryFn: async () => {
      const { data: settings } = await supabase
        .from("app_settings")
        .select("*")
        .eq("id", 1)
        .maybeSingle();
      const settingsObj = (settings ?? null) as Record<string, unknown> | null;
      const currentEnv = (settingsObj?.current_environment as string) || "test";
      const sequenceConfig = extractSurveySequenceConfig(settingsObj, "customer");
      const supplierSequenceConfig = extractSurveySequenceConfig(settingsObj, "supplier");

      const { data, error } = await supabase
        .from("surveys")
        .select("*, message_templates(id, name, type)")
        .or(`environment.eq.${currentEnv},environment.eq.test,card_code.eq.TESTE,card_code.eq.TESTE_FORNECEDOR`)
        .order("created_at", { ascending: false });

      if (error) throw new Error(error.message);
      return {
        surveys: (data ?? []) as SurveyRecord[],
        sequenceConfig,
        supplierSequenceConfig,
      };
    },
  });

  const surveys = surveysData?.surveys ?? [];
  const sequenceConfig = surveysData?.sequenceConfig ?? DEFAULT_SURVEY_SEQUENCE_CONFIG;
  const supplierSequenceConfig =
    surveysData?.supplierSequenceConfig ?? DEFAULT_SUPPLIER_SURVEY_SEQUENCE_CONFIG;

  // 2. Extract unique branch numbers for branch filter
  const branchOptions = Array.from(new Set(surveys.map((s) => String(s.bpl_id ?? 1)))).sort(
    (a, b) => Number(a) - Number(b),
  );

  const getActiveRef = (): string => {
    if (granularity === "day") return day;
    if (granularity === "week") return week;
    if (granularity === "month") return month;
    if (granularity === "year") return year;
    return from;
  };

  const handleApplyFilters = () => {
    let computedRange: { from: string; to: string } | null = null;
    if (granularity === "all") {
      computedRange = null;
    } else if (granularity === "custom") {
      computedRange = { from, to };
    } else {
      computedRange = resolveDateRange(granularity, getActiveRef());
    }

    setAppliedFilters({
      granularity,
      range: computedRange,
      search: draftSearch.trim(),
      bplFilter: draftBplFilter,
      categoryFilter: draftCategoryFilter,
      originFilter: draftOriginFilter,
    });
    setHasFiltered(true);
  };

  const handleResetFilters = () => {
    setGranularity("day");
    setDay(getBrazilDateString());
    setDraftSearch("");
    setDraftBplFilter("all");
    setDraftCategoryFilter("all");
    setDraftOriginFilter("all");
    setAppliedFilters({
      granularity: "day",
      range: null,
      search: "",
      bplFilter: "all",
      categoryFilter: "all",
      originFilter: "all",
    });
    setStatusTab("all");
    setHasFiltered(false);
  };

  // 3. Filter in memory based on applied date range, category, search query, branch and status tab
  const dateAndSearchFiltered = surveys.filter((s) => {
    if (!hasFiltered) return false;

    // Origin filter (Produção vs Envio de Teste)
    if (appliedFilters.originFilter === "test" && !isTestSurvey(s)) return false;
    if (appliedFilters.originFilter === "production" && isTestSurvey(s)) return false;

    // Dispatch Category filter (NPS, Dias sem Comprar, Aniversário, Outras Campanhas)
    if (appliedFilters.categoryFilter !== "all") {
      if (getSurveyDispatchCategory(s) !== appliedFilters.categoryFilter) {
        return false;
      }
    }

    // Date range filter: matches either invoice_date (DocDate) OR created_at
    if (appliedFilters.range) {
      const { from: rFrom, to: rTo } = appliedFilters.range;
      const invDate = s.invoice_date ? s.invoice_date.slice(0, 10) : "";
      const createdDate = s.created_at ? s.created_at.slice(0, 10) : "";

      const matchInvoice = Boolean(invDate && invDate >= rFrom && invDate <= rTo);
      const matchCreated = Boolean(createdDate && createdDate >= rFrom && createdDate <= rTo);

      if (!matchInvoice && !matchCreated) {
        return false;
      }
    }

    // Branch filter
    if (appliedFilters.bplFilter !== "all") {
      const bNum = String(s.bpl_id ?? 1);
      if (bNum !== appliedFilters.bplFilter) return false;
    }

    // Text Search filter (Client, NF, Phone, Contact, Salesperson)
    if (appliedFilters.search) {
      const q = appliedFilters.search.toLowerCase();
      const matchCard =
        s.card_name?.toLowerCase().includes(q) || s.card_code?.toLowerCase().includes(q);
      const matchDoc = String(s.sap_doc_num || "").includes(q);
      const matchContact = s.contact_name?.toLowerCase().includes(q);
      const matchPhone = s.phone?.toLowerCase().includes(q);
      const matchSeller = s.salesperson_name?.toLowerCase().includes(q);
      if (!matchCard && !matchDoc && !matchContact && !matchPhone && !matchSeller) {
        return false;
      }
    }

    return true;
  });

  const getRowSequenceConfig = (s: SurveyRecord) =>
    getSurveyAudience(s) === "supplier" ? supplierSequenceConfig : sequenceConfig;

  const isScoredAnswer = (s: SurveyRecord) => isSurveyAnswered(s, getRowSequenceConfig(s));
  const isSentStatus = (s: SurveyRecord) =>
    s.status === "sent" ||
    s.status === "sent_email" ||
    (s.status === "answered" && !isScoredAnswer(s));

  // Filter further by Status Tab
  const tabFiltered = dateAndSearchFiltered.filter((s) => {
    if (statusTab === "pending" && s.status !== "pending") return false;
    if (statusTab === "sent" && !isSentStatus(s)) return false;
    if (statusTab === "answered" && !isScoredAnswer(s)) return false;
    if (statusTab === "failed" && s.status !== "failed") return false;
    return true;
  });

  const countAll = dateAndSearchFiltered.length;
  const countAnswered = dateAndSearchFiltered.filter(isScoredAnswer).length;
  const countSent = dateAndSearchFiltered.filter(isSentStatus).length;
  const countPending = dateAndSearchFiltered.filter((s) => s.status === "pending").length;
  const countFailed = dateAndSearchFiltered.filter((s) => s.status === "failed").length;

  // 4. CSV Export Handler
  const handleExportCSV = async () => {
    if (tabFiltered.length === 0) {
      return toast.warning("Nenhum registro para exportar com os filtros atuais.");
    }

    const headers = [
      "Data e Horário",
      "Origem",
      "Tipo de Disparo",
      "NF",
      "Filial",
      "Cod Cliente",
      "Cliente",
      "Contato",
      "Telefone (WhatsApp)",
      "Status",
      "Nota / Média",
      ...sequenceConfig.questions.map((q) => q.label),
      "Comentário / Detalhes de Erro",
      "Vendedor",
    ];

    const rows = tabFiltered.map((s) => {
      const rowConfig = getRowSequenceConfig(s);
      const scored = scoredAnswers(s.answers, rowConfig);
      const avg = averageScore(scored.map((a) => a.score));
      const scoreOrAvg = s.score ?? (avg != null ? avg : "");
      return [
        new Date(s.created_at).toLocaleString("pt-BR", { timeZone: "America/Belem" }),
        isTestSurvey(s) ? "Envio de Teste" : "Produção",
        `"${getSurveyDispatchCategoryPlainLabel(getSurveyDispatchCategory(s))}"`,
        s.sap_doc_num ?? "",
        s.bpl_id ?? 1,
        s.card_code ?? "",
        `"${(s.card_name || "").replace(/"/g, '""')}"`,
        `"${(s.contact_name || "").replace(/"/g, '""')}"`,
        `"${formatPhoneForCsv(s.phone).replace(/"/g, '""')}"`,
        s.status,
        scoreOrAvg,
        ...sequenceConfig.questions.map((q) => {
          const val = s.answers?.[q.key];
          return val === null ? "N/A" : (val ?? "");
        }),
        `"${(s.comment || s.error_message || "").replace(/"/g, '""')}"`,
        `"${(s.salesperson_name || "").replace(/"/g, '""')}"`,
      ];
    });

    const csvContent = "\uFEFF" + [headers.join(";"), ...rows.map((e) => e.join(";"))].join("\n");
    const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.setAttribute("href", url);
    link.setAttribute(
      "download",
      `pesquisas_satisfacao_petruz_${new Date().toISOString().slice(0, 10)}.csv`,
    );
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);

    try {
      await logExportFn({
        data: {
          count: tabFiltered.length,
          dateFrom: appliedFilters.range?.from,
          dateTo: appliedFilters.range?.to,
          statusFilter: statusTab,
        },
      });
      toast.success(`${tabFiltered.length} registros exportados com sucesso!`);
    } catch (e) {
      console.error("Falha ao registrar auditoria do CSV:", e);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Consultar Pesquisas</h1>
          <p className="text-sm text-muted-foreground">
            Consulte todos os envios e pesquisas realizados via WhatsApp (NPS, Dias sem Comprar,
            Mensagens de Aniversário e Outras Campanhas), acompanhe feedbacks e reenvie falhas.
          </p>
        </div>
        <div className="flex items-center gap-2">
          {hasFiltered && (
            <Button
              variant="outline"
              size="sm"
              onClick={handleExportCSV}
              disabled={tabFiltered.length === 0}
              className="h-9 gap-1.5 font-medium shadow-sm"
            >
              <Download className="size-4" />
              Exportar CSV ({tabFiltered.length})
            </Button>
          )}
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              refetch();
              refetchStalePending();
              toast.info("Histórico de pesquisas atualizado.");
            }}
            disabled={isFetching}
            className="h-9 gap-1.5"
          >
            <RotateCcw className={`size-4 ${isFetching ? "animate-spin" : ""}`} />
            Atualizar
          </Button>
        </div>
      </div>

      {/* Item 10: Conciliação de Registros Presos em Pending */}
      {stalePendingData && stalePendingData.items.length > 0 && (
        <Card className="border-amber-500/40 bg-amber-500/5 shadow-sm">
          <CardHeader className="pb-2">
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
              <div className="flex items-center gap-2">
                <AlertTriangle className="size-5 text-amber-500 shrink-0" />
                <CardTitle className="text-base font-semibold text-amber-700 dark:text-amber-400">
                  Registros Pendentes Aguardando Conciliação Manual ({stalePendingData.items.length})
                </CardTitle>
              </div>
              <Badge variant="outline" className="text-xs border-amber-500/40 w-fit">
                Pendentes há mais de {stalePendingData.staleMinutes} min
              </Badge>
            </div>
            <p className="text-xs text-muted-foreground">
              Estes disparos permaneceram em <code>pending</code> (para evitar duplicidade em caso
              de queda de conexão após o envio). Verifique o status da Zenvia abaixo e escolha entre
              marcar como enviado ou liberar para nova tentativa.
            </p>
          </CardHeader>
          <CardContent className="space-y-2 pt-2">
            <div className="divide-y divide-border/50 rounded-md border border-border/60 bg-background">
              {stalePendingData.items.map((item: StalePendingSurveyItem) => (
                <div
                  key={item.id}
                  className="p-3 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3 text-xs"
                >
                  <div className="space-y-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <Badge variant="secondary" className="text-[10px]">
                        {getSurveyDispatchCategoryLabel(item.dispatch_category)}
                      </Badge>
                      <span className="font-semibold text-foreground">
                        {item.card_code} — {item.card_name || item.contact_name || "Cliente"}
                      </span>
                      {item.sap_doc_num ? (
                        <span className="text-muted-foreground font-mono">
                          (NF {item.sap_doc_num})
                        </span>
                      ) : null}
                    </div>
                    <div className="text-[11px] text-muted-foreground flex flex-wrap items-center gap-x-4 gap-y-1">
                      <span>
                        Última atualização:{" "}
                        <strong className="font-mono">
                          {formatLocalizedDateTime(item.updated_at)}
                        </strong>
                      </span>
                      <span>
                        Status Zenvia:{" "}
                        <strong
                          className={
                            item.webhookStatus
                              ? "text-emerald-600 dark:text-emerald-400"
                              : "text-amber-600 dark:text-amber-400"
                          }
                        >
                          {item.webhookStatus ||
                            "Sem confirmação de entrega — decisão manual necessária"}
                        </strong>
                      </span>
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <Button
                      type="button"
                      size="sm"
                      variant="default"
                      disabled={resolvingPendingId === item.id}
                      onClick={() => handleResolveStalePending(item.id, "mark_sent")}
                      className="h-8 text-xs gap-1"
                    >
                      {resolvingPendingId === item.id ? (
                        <Loader2 className="size-3.5 animate-spin" />
                      ) : (
                        <CheckCircle2 className="size-3.5" />
                      )}
                      Marcar como Enviado
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={resolvingPendingId === item.id}
                      onClick={() => handleResolveStalePending(item.id, "release_for_retry")}
                      className="h-8 text-xs gap-1"
                    >
                      <RotateCcw className="size-3.5" />
                      Liberar p/ Nova Tentativa
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      )}

      {/* Filter Card */}
      <Card className="shadow-sm border-border/60">
        <CardHeader className="pb-3 border-b border-border/40">
          <CardTitle className="text-base font-semibold">
            Parâmetros de Consulta de Pesquisas
          </CardTitle>
        </CardHeader>
        <CardContent className="pt-4 space-y-4">
          <div className="flex flex-wrap items-end gap-3">
            {/* Origin Selector (Produção vs Envio de Teste) */}
            <div className="space-y-1 w-full sm:w-auto">
              <Label className="text-xs text-muted-foreground">Origem</Label>
              <Select
                value={draftOriginFilter}
                onValueChange={(val) =>
                  setDraftOriginFilter(val as "all" | "production" | "test")
                }
              >
                <SelectTrigger className="w-full sm:w-[160px] h-9">
                  <SelectValue placeholder="Todas as Origens" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">Todas as Origens</SelectItem>
                  <SelectItem value="production">Produção</SelectItem>
                  <SelectItem value="test">Envio de Teste</SelectItem>
                </SelectContent>
              </Select>
            </div>

            {/* Dispatch Category Selector */}
            <div className="space-y-1 w-full sm:w-auto">
              <Label className="text-xs text-muted-foreground">Tipo de Disparo</Label>
              <Select
                value={draftCategoryFilter}
                onValueChange={(val) =>
                  setDraftCategoryFilter(val as "all" | SurveyDispatchCategory)
                }
              >
                <SelectTrigger className="w-full sm:w-[200px] h-9">
                  <SelectValue placeholder="Todos os Disparos" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">Todos os Disparos</SelectItem>
                  <SelectItem value="nps">📊 NPS Cliente</SelectItem>
                  <SelectItem value="nps_supplier">🏭 NPS Fornecedor</SelectItem>
                  <SelectItem value="winback">🔄 Dias sem Comprar</SelectItem>
                  <SelectItem value="birthday">🎂 Mensagens de Aniversário</SelectItem>
                  <SelectItem value="campaigns">💬 Outras Campanhas</SelectItem>
                </SelectContent>
              </Select>
            </div>

            {/* Period Selector */}
            <div className="space-y-1 w-full sm:w-auto">
              <Label className="text-xs text-muted-foreground">Filtro de Período</Label>
              <Select
                value={granularity}
                onValueChange={(val) => setGranularity(val as Granularity | "all")}
              >
                <SelectTrigger className="w-full sm:w-[170px] h-9">
                  <SelectValue placeholder="Período" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="day">Diário</SelectItem>
                  <SelectItem value="week">Semanal</SelectItem>
                  <SelectItem value="month">Mensal</SelectItem>
                  <SelectItem value="year">Anual</SelectItem>
                  <SelectItem value="custom">Personalizado</SelectItem>
                  <SelectItem value="all">Todas as Datas</SelectItem>
                </SelectContent>
              </Select>
            </div>

            {granularity === "day" && (
              <div className="space-y-1 w-full sm:w-auto">
                <Label className="text-xs text-muted-foreground">Data</Label>
                <Input
                  type="date"
                  className="w-full sm:w-[150px] h-9"
                  value={day}
                  onChange={(e) => setDay(e.target.value)}
                />
              </div>
            )}

            {granularity === "week" && (
              <div className="space-y-1 w-full sm:w-auto">
                <Label className="text-xs text-muted-foreground">Semana</Label>
                <Input
                  type="week"
                  className="w-full sm:w-[160px] h-9"
                  value={week}
                  onChange={(e) => setWeek(e.target.value)}
                />
              </div>
            )}

            {granularity === "month" && (
              <div className="space-y-1 w-full sm:w-auto">
                <Label className="text-xs text-muted-foreground">Mês</Label>
                <Input
                  type="month"
                  className="w-full sm:w-[160px] h-9"
                  value={month}
                  onChange={(e) => setMonth(e.target.value)}
                />
              </div>
            )}

            {granularity === "year" && (
              <div className="space-y-1 w-full sm:w-auto">
                <Label className="text-xs text-muted-foreground">Ano</Label>
                <Input
                  type="number"
                  min="2020"
                  max="2035"
                  className="w-full sm:w-[120px] h-9"
                  value={year}
                  onChange={(e) => setYear(e.target.value)}
                />
              </div>
            )}

            {granularity === "custom" && (
              <>
                <div className="space-y-1 w-full sm:w-auto">
                  <Label className="text-xs text-muted-foreground">De</Label>
                  <Input
                    type="date"
                    className="w-full sm:w-[140px] h-9"
                    value={from}
                    onChange={(e) => setFrom(e.target.value)}
                  />
                </div>
                <div className="space-y-1 w-full sm:w-auto">
                  <Label className="text-xs text-muted-foreground">Até</Label>
                  <Input
                    type="date"
                    className="w-full sm:w-[140px] h-9"
                    value={to}
                    onChange={(e) => setTo(e.target.value)}
                  />
                </div>
              </>
            )}

            {/* Branch Selector */}
            {branchOptions.length > 0 && (
              <div className="space-y-1 w-full sm:w-auto">
                <Label className="text-xs text-muted-foreground">Filial</Label>
                <Select value={draftBplFilter} onValueChange={setDraftBplFilter}>
                  <SelectTrigger className="w-full sm:w-[150px] h-9">
                    <SelectValue placeholder="Todas as filiais" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">Todas as filiais</SelectItem>
                    {branchOptions.map((b) => (
                      <SelectItem key={b} value={b}>
                        {b}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}

            {/* Quick Search */}
            <div className="space-y-1 flex-1 min-w-[200px] w-full sm:w-auto">
              <Label className="text-xs text-muted-foreground">Busca Rápida</Label>
              <div className="relative">
                <Search className="absolute left-2.5 top-2.5 size-4 text-muted-foreground" />
                <Input
                  type="search"
                  placeholder="Cliente, NF, Contato, Telefone..."
                  value={draftSearch}
                  onChange={(e) => setDraftSearch(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && handleApplyFilters()}
                  className="pl-8 h-9 w-full"
                />
              </div>
            </div>

            {/* Action Buttons */}
            <Button
              type="button"
              onClick={handleApplyFilters}
              className="h-9 gap-1.5 font-medium shadow-sm w-full sm:w-auto"
            >
              <Filter className="size-4" /> Filtrar Pesquisas
            </Button>

            {hasFiltered && (
              <Button
                variant="ghost"
                size="sm"
                onClick={handleResetFilters}
                className="h-9 text-xs text-muted-foreground hover:text-foreground w-full sm:w-auto"
              >
                Limpar Filtros
              </Button>
            )}
          </div>
        </CardContent>
      </Card>

      {/* Content Area */}
      {!hasFiltered ? (
        <Card className="border-dashed border-2 py-12 text-center bg-card/40">
          <CardContent className="flex flex-col items-center justify-center space-y-3">
            <div className="rounded-full bg-primary/10 p-4 text-primary">
              <CalendarSearch className="size-8" />
            </div>
            <h3 className="text-lg font-semibold">Consulte o Histórico de Pesquisas</h3>
            <p className="text-sm text-muted-foreground max-w-md">
              Selecione o filtro de período ou informe a data desejada acima e clique no botão{" "}
              <strong className="text-foreground">"Filtrar Pesquisas"</strong> para visualizar os
              registros de envio, respostas e falhas.
            </p>
          </CardContent>
        </Card>
      ) : isLoading ? (
        <div className="flex flex-col items-center justify-center min-h-[300px] gap-3">
          <Loader2 className="size-8 animate-spin text-primary" />
          <p className="text-sm text-muted-foreground">Carregando histórico de pesquisas...</p>
        </div>
      ) : (
        <div className="space-y-4">
          {/* Status Tabs */}
          <div className="overflow-x-auto pb-1">
            <Tabs value={statusTab} onValueChange={setStatusTab}>
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <TabsList className="flex flex-wrap sm:grid sm:grid-cols-5 w-full max-w-3xl h-auto p-1 gap-1">
                  <TabsTrigger value="all" className="flex-1 min-w-[80px]">
                    Todas ({countAll})
                  </TabsTrigger>
                  <TabsTrigger value="answered" className="flex-1 min-w-[90px]">
                    Respondidas ({countAnswered})
                  </TabsTrigger>
                  <TabsTrigger value="sent" className="flex-1 min-w-[80px]">
                    Enviadas ({countSent})
                  </TabsTrigger>
                  <TabsTrigger value="pending" className="flex-1 min-w-[80px]">
                    Pendentes ({countPending})
                  </TabsTrigger>
                  <TabsTrigger
                    value="failed"
                    className={`flex-1 min-w-[80px] ${
                      countFailed > 0 ? "text-rose-600 dark:text-rose-400 font-semibold" : ""
                    }`}
                  >
                    {countFailed > 0 ? `⚠️ Falhas (${countFailed})` : `Falhas (${countFailed})`}
                  </TabsTrigger>
                </TabsList>

                {countFailed > 0 && (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={handleSyncAllFailed}
                    disabled={isSyncingAllFailed}
                    className="h-9 gap-1.5 font-medium border-amber-500/40 text-amber-600 dark:text-amber-400 hover:bg-amber-500/10 shadow-sm whitespace-nowrap self-start sm:self-auto"
                    title="Consulta e recarrega os telefones atualizados no cadastro do SAP para todos os clientes dos envios que falharam"
                  >
                    <RefreshCw className={`size-4 ${isSyncingAllFailed ? "animate-spin" : ""}`} />
                    {isSyncingAllFailed
                      ? "Buscando no SAP..."
                      : `Recarregar Telefones do SAP (${countFailed})`}
                  </Button>
                )}
              </div>
            </Tabs>
          </div>

          {/* Table */}
          <SurveysTable
            surveys={tabFiltered}
            sequenceConfig={sequenceConfig}
            supplierSequenceConfig={supplierSequenceConfig}
            onResend={handleResend}
            resendingId={resendingId}
            onRefreshContact={handleRefreshContact}
            refreshingCardCode={syncingCardCode}
          />
        </div>
      )}
    </div>
  );
}
