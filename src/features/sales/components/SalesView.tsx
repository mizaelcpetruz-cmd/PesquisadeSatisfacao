import { useState, useEffect, useMemo } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { supabase } from "@/integrations/supabase/client";
import {
  fetchClosedSales,
  fetchSupplierPurchaseOrders,
  refreshSingleContact,
} from "../sales.functions";
import { sendSurveys, sendSupplierSurveys } from "@/features/surveys/surveys.functions";
import { SalesFilters } from "./SalesFilters";
import { SalesTable } from "./SalesTable";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { toast } from "sonner";
import {
  Loader2,
  Send,
  RefreshCcw,
  Filter,
  CheckCircle2,
  AlertTriangle,
  Info,
  X,
  FlaskConical,
} from "lucide-react";
import {
  getBrazilDateString,
  getISOWeekString,
  resolveDateRange,
  type Granularity,
} from "@/core/utils/date.utils";
import type { SaleRow, SupplierPurchaseOrderRow } from "@/integrations/sap/sap.types";
import {
  getNormalizedCategory,
  getTemplateAudience,
  isTemplateActive,
  type MessageTemplateItem,
  type NpsAudienceType,
} from "@/features/templates/types";
import { stripInternalTemplatePrefix } from "@/features/templates/components/TemplateModal";
import { TestDispatchModal } from "@/features/templates/components/TestDispatchModal";
import { isSequenceTemplate } from "@/features/surveys/sequence";

interface DispatchResultItem {
  docEntry: number;
  docNum: number;
  ok: boolean;
  status: "sent" | "failed" | "already_sent" | "opt_out";
  error?: string;
}

export function SalesView() {
  const qc = useQueryClient();
  const today = getBrazilDateString();
  const [granularity, setGranularity] = useState<Granularity>("day");
  const [day, setDay] = useState(today);
  const [week, setWeek] = useState(() => getISOWeekString(new Date()));
  const [month, setMonth] = useState(today.slice(0, 7));
  const [year, setYear] = useState(today.slice(0, 4));
  const [from, setFrom] = useState(today);
  const [to, setTo] = useState(today);

  const [audience, setAudience] = useState<NpsAudienceType>("customer");
  const [appliedRange, setAppliedRange] = useState<{ from: string; to: string } | null>(null);

  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [templateId, setTemplateId] = useState<string>("");
  const [refreshingCardCode, setRefreshingCardCode] = useState<string | null>(null);
  const [lastDispatchResults, setLastDispatchResults] = useState<DispatchResultItem[] | null>(null);
  const [testModalOpen, setTestModalOpen] = useState(false);

  const fetchSalesFn = useServerFn(fetchClosedSales);
  const fetchOrdersFn = useServerFn(fetchSupplierPurchaseOrders);
  const refreshContactFn = useServerFn(refreshSingleContact);
  const sendSurveysFn = useServerFn(sendSurveys);
  const sendSupplierSurveysFn = useServerFn(sendSupplierSurveys);

  const getActiveRef = () => {
    if (granularity === "day") return day;
    if (granularity === "week") return week;
    if (granularity === "month") return month;
    if (granularity === "year") return year;
    return from;
  };

  // 1. Query Sales from SAP (Customer mode)
  const {
    data: sales = [],
    isLoading: isLoadingSales,
    isFetching: isFetchingSales,
    refetch: refetchSales,
    error: salesError,
  } = useQuery({
    queryKey: ["sap-sales", appliedRange?.from, appliedRange?.to],
    queryFn: () => fetchSalesFn({ data: { ...appliedRange!, forceFresh: true } }),
    enabled: Boolean(appliedRange) && audience === "customer",
  });

  // 1b. Query Purchase Orders from SAP (Supplier mode)
  const {
    data: purchaseOrders = [],
    isLoading: isLoadingOrders,
    isFetching: isFetchingOrders,
    refetch: refetchOrders,
    error: ordersError,
  } = useQuery({
    queryKey: ["sap-purchase-orders", appliedRange?.from, appliedRange?.to],
    queryFn: () => fetchOrdersFn({ data: { ...appliedRange!, forceFresh: true } }),
    enabled: Boolean(appliedRange) && audience === "supplier",
  });

  const isLoadingList = audience === "customer" ? isLoadingSales : isLoadingOrders;
  const isFetchingList = audience === "customer" ? isFetchingSales : isFetchingOrders;
  const listError = audience === "customer" ? salesError : ordersError;
  const refetch = audience === "customer" ? refetchSales : refetchOrders;

  const handleFilter = () => {
    const computedRange =
      granularity === "custom" ? { from, to } : resolveDateRange(granularity, getActiveRef());
    if (
      appliedRange &&
      appliedRange.from === computedRange.from &&
      appliedRange.to === computedRange.to
    ) {
      refetch();
    } else {
      setAppliedRange(computedRange);
    }
  };

  const handleRefreshContact = async (cardCode: string) => {
    setRefreshingCardCode(cardCode);
    try {
      const updated = await refreshContactFn({ data: { cardCode } });
      qc.setQueryData<SaleRow[]>(
        ["sap-sales", appliedRange?.from, appliedRange?.to],
        (prev) =>
          prev?.map((s) =>
            s.cardCode === cardCode
              ? {
                  ...s,
                  phone: updated.phone,
                  contactName: updated.contactName ?? s.contactName,
                  email: updated.email ?? s.email,
                  recebePesquisa: updated.recebePesquisa,
                }
              : s,
          ) ?? [],
      );
      if (updated.phone) {
        toast.success(`Telefone atualizado do SAP: ${updated.phone}`);
      } else {
        toast.warning(`Cliente consultado no SAP, mas continua sem celular/WhatsApp cadastrado.`);
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Falha ao recarregar contato do SAP";
      toast.error(msg);
    } finally {
      setRefreshingCardCode(null);
    }
  };

  // 2. Query All Message Templates (same cache key as TemplatesView)
  const { data: allTemplates = [] } = useQuery({
    queryKey: ["templates-list"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("message_templates")
        .select("*")
        .order("is_default", { ascending: false })
        .order("name");
      if (error) throw new Error(error.message);
      return (data ?? []) as MessageTemplateItem[];
    },
  });

  // Filtra apenas modelos ativos de NPS do público selecionado
  const npsTemplates = useMemo(
    () =>
      allTemplates.filter(
        (t) =>
          isTemplateActive(t) &&
          getTemplateAudience(t) === audience &&
          getNormalizedCategory(t.type, t.name) === "inicial",
      ),
    [allTemplates, audience],
  );

  useEffect(() => {
    if (npsTemplates.length === 0) {
      if (templateId) setTemplateId("");
      return;
    }
    const stillValid = npsTemplates.some((t) => t.id === templateId);
    if (!stillValid) {
      const preferred =
        npsTemplates.find((t) => isSequenceTemplate(t.name)) ||
        npsTemplates.find((t) => t.is_default) ||
        npsTemplates[0];
      if (preferred) setTemplateId(preferred.id);
    }
  }, [npsTemplates, templateId]);

  // 3. Send Surveys Mutation
  const sendMutation = useMutation({
    mutationFn: async () => {
      if (!templateId) {
        throw new Error(
          "Nenhum modelo ativo de NPS encontrado. Cadastre ou ative o modelo em Modelos de Mensagens.",
        );
      }
      if (audience === "supplier") {
        const selectedOrders = purchaseOrders.filter(
          (o) => selected.has(o.docEntry) && o.orderStatus === "closed",
        );
        if (selectedOrders.length === 0) {
          throw new Error("Selecione ao menos um pedido de compra concluído para disparar.");
        }
        return sendSupplierSurveysFn({
          data: {
            templateId,
            orders: selectedOrders,
          },
        });
      }

      const selectedSales = sales.filter((s) => selected.has(s.docEntry));
      if (selectedSales.length === 0) {
        throw new Error("Selecione ao menos uma venda para disparar.");
      }

      return sendSurveysFn({
        data: {
          templateId,
          sales: selectedSales,
        },
      });
    },
    onSuccess: (res) => {
      setLastDispatchResults(res);
      const sentCount = res.filter((r) => r.status === "sent").length;
      const alreadySentCount = res.filter((r) => r.status === "already_sent").length;
      const failedItems = res.filter((r) => r.status === "failed");
      const optOutItems = res.filter((r) => r.status === "opt_out");

      if (
        sentCount > 0 &&
        failedItems.length === 0 &&
        alreadySentCount === 0 &&
        optOutItems.length === 0
      ) {
        toast.success(`Todas as ${sentCount} pesquisas foram enviadas com sucesso!`);
      } else if (
        alreadySentCount > 0 &&
        sentCount === 0 &&
        failedItems.length === 0 &&
        optOutItems.length === 0
      ) {
        toast.info(
          `${alreadySentCount} nota(s) já haviam sido enviadas anteriormente (disparo duplicado evitado).`,
        );
      } else {
        if (sentCount > 0) {
          toast.success(`${sentCount} pesquisa(s) enviada(s) com sucesso.`);
        }
        if (alreadySentCount > 0) {
          toast.info(`${alreadySentCount} nota(s) já haviam sido enviadas anteriormente.`);
        }
        if (failedItems.length > 0) {
          const firstReason = failedItems[0].error ? ` Motivo: ${failedItems[0].error}` : "";
          toast.error(`${failedItems.length} pesquisa(s) falharam no envio.${firstReason}`);
        }
        if (optOutItems.length > 0) {
          const firstReason = optOutItems[0].error ? ` (${optOutItems[0].error})` : "";
          toast.warning(
            `${optOutItems.length} cliente(s) bloqueados por consentimento/Opt-Out no SAP.${firstReason}`,
          );
        }
      }

      setSelected(new Set());
      qc.invalidateQueries({ queryKey: ["dashboard-metrics"] });
      qc.invalidateQueries({ queryKey: ["surveys-list"] });
      qc.invalidateQueries({ queryKey: ["sap-sales"] });
      qc.invalidateQueries({ queryKey: ["sap-purchase-orders"] });
    },
    onError: (err: unknown) => {
      const msg = err instanceof Error ? err.message : "Erro ao disparar pesquisas.";
      toast.error(msg);
    },
  });

  const toggleSelect = (docEntry: number) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(docEntry)) next.delete(docEntry);
      else next.add(docEntry);
      return next;
    });
  };

  const toggleSelectAll = () => {
    if (selected.size === sales.length) {
      setSelected(new Set());
    } else {
      setSelected(new Set(sales.map((s) => s.docEntry)));
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Envio Manual</h1>
          <p className="text-sm text-muted-foreground">
            {audience === "customer"
              ? "Consulte as Notas Fiscais de Saída emitidas no SAP e realize o envio manual de pesquisas."
              : "Consulte os Pedidos de Compra no SAP e envie pesquisas de satisfação para fornecedores após o recebimento."}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Tabs
            value={audience}
            onValueChange={(v) => {
              setAudience(v as NpsAudienceType);
              setSelected(new Set());
              setLastDispatchResults(null);
            }}
          >
            <TabsList className="h-9">
              <TabsTrigger value="customer" className="text-xs">
                Clientes (NFs)
              </TabsTrigger>
              <TabsTrigger value="supplier" className="text-xs">
                Fornecedores (Pedidos)
              </TabsTrigger>
            </TabsList>
          </Tabs>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => setTestModalOpen(true)}
            className="h-9 gap-1.5 font-medium"
          >
            <FlaskConical className="size-4" />
            Disparo de Teste
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              if (appliedRange) {
                refetch();
                toast.info("Recarregando documentos e contatos diretamente do SAP...");
              } else {
                handleFilter();
              }
            }}
            disabled={isFetchingList}
            className="h-9 gap-1.5"
            title="Recarrega os documentos e contatos atualizados do SAP"
          >
            <RefreshCcw
              className={`size-4 ${isFetchingList ? "animate-spin text-primary" : ""}`}
            />
            Recarregar do SAP
          </Button>
        </div>
      </div>

      {/* Filter and Dispatch Card */}
      <Card className="shadow-sm border-border/60">
        <CardHeader className="pb-3 border-b border-border/40">
          <CardTitle className="text-base font-semibold">
            Parâmetros de Consulta & Disparo
          </CardTitle>
        </CardHeader>
        <CardContent className="pt-4 space-y-4">
          <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4">
            <SalesFilters
              granularity={granularity}
              onGranularityChange={setGranularity}
              day={day}
              onDayChange={setDay}
              week={week}
              onWeekChange={setWeek}
              month={month}
              onMonthChange={setMonth}
              year={year}
              onYearChange={setYear}
              from={from}
              onFromChange={setFrom}
              to={to}
              onToChange={setTo}
              onFilter={handleFilter}
              isLoading={isFetchingList}
            />

            {/* Template Selector & Send Action */}
            <div className="flex flex-wrap items-end gap-3 pt-2 lg:pt-0 border-t lg:border-t-0 border-border/40">
              <div className="space-y-1">
                <label className="text-xs text-muted-foreground">Modelo de Mensagem (NPS)</label>
                {npsTemplates.length > 0 ? (
                  <Select value={templateId} onValueChange={setTemplateId}>
                    <SelectTrigger className="w-[240px] h-9">
                      <SelectValue placeholder="Selecione o modelo de NPS" />
                    </SelectTrigger>
                    <SelectContent>
                      {npsTemplates.map((t) => (
                        <SelectItem key={t.id} value={t.id}>
                          {stripInternalTemplatePrefix(t.name) || t.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                ) : (
                  <div className="h-9 px-3 rounded-md border border-dashed border-amber-500/40 bg-amber-500/10 text-amber-600 dark:text-amber-400 text-xs flex items-center">
                    Nenhum modelo NPS ativo
                  </div>
                )}
              </div>

              <Button
                onClick={() => sendMutation.mutate()}
                disabled={selected.size === 0 || !templateId || sendMutation.isPending}
                className="h-9 gap-1.5 font-medium shadow-sm"
              >
                {sendMutation.isPending ? (
                  <>
                    <Loader2 className="size-4 animate-spin" />
                    Enviando...
                  </>
                ) : (
                  <>
                    <Send className="size-4" />
                    Disparar ({selected.size})
                  </>
                )}
              </Button>
            </div>
          </div>
          <div className="text-[11px] text-muted-foreground bg-muted/30 px-3 py-1.5 rounded border border-border/40 flex items-center justify-between flex-wrap gap-2">
            <span>
              🕒 <strong>Horário Comercial Obrigatório:</strong> Disparos para clientes permitidos
              das <strong>08:00 às 18:00</strong> (fuso de Belém).
            </span>
            <span>
              📅 <strong>Dias Úteis:</strong> Segunda a Sexta-feira (bloqueado em feriados e finais
              de semana).
            </span>
          </div>
        </CardContent>
      </Card>

      {/* Detailed Results from Last Dispatch */}
      {lastDispatchResults && lastDispatchResults.length > 0 && (
        <Card className="shadow-sm border-border/60">
          <CardHeader className="py-3 border-b border-border/40 flex flex-row items-center justify-between space-y-0">
            <CardTitle className="text-sm font-semibold">
              Resultado do Último Envio ({lastDispatchResults.length} nota(s))
            </CardTitle>
            <Button
              variant="ghost"
              size="icon"
              className="size-7"
              onClick={() => setLastDispatchResults(null)}
              title="Fechar resumo"
            >
              <X className="size-3.5" />
            </Button>
          </CardHeader>
          <CardContent className="p-0 divide-y divide-border/40 max-h-[240px] overflow-y-auto">
            {lastDispatchResults.map((r) => (
              <div
                key={`${r.docEntry}-${r.status}`}
                className="px-4 py-2.5 flex items-start justify-between gap-3 text-xs"
              >
                <div className="flex items-start gap-2 min-w-0">
                  {r.status === "sent" ? (
                    <CheckCircle2 className="size-4 text-emerald-500 shrink-0 mt-0.5" />
                  ) : r.status === "already_sent" ? (
                    <Info className="size-4 text-blue-500 shrink-0 mt-0.5" />
                  ) : (
                    <AlertTriangle className="size-4 text-rose-500 shrink-0 mt-0.5" />
                  )}
                  <div className="min-w-0">
                    <span className="font-semibold">NF {r.docNum}</span>
                    {r.error ? (
                      <p className="text-[11px] text-muted-foreground break-words mt-0.5">
                        {r.error}
                      </p>
                    ) : (
                      <p className="text-[11px] text-emerald-600 dark:text-emerald-400 mt-0.5">
                        Enviado com sucesso via WhatsApp.
                      </p>
                    )}
                  </div>
                </div>
                <Badge
                  variant="outline"
                  className={`text-[10px] shrink-0 ${
                    r.status === "sent"
                      ? "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/20"
                      : r.status === "already_sent"
                        ? "bg-blue-500/10 text-blue-600 dark:text-blue-400 border-blue-500/20"
                        : r.status === "opt_out"
                          ? "bg-amber-500/10 text-amber-600 dark:text-amber-400 border-amber-500/20"
                          : "bg-rose-500/10 text-rose-600 dark:text-rose-400 border-rose-500/20"
                  }`}
                >
                  {r.status === "sent"
                    ? "Enviada"
                    : r.status === "already_sent"
                      ? "Já enviada"
                      : r.status === "opt_out"
                        ? "Sem consentimento / Opt-Out"
                        : "Falhou"}
                </Badge>
              </div>
            ))}
          </CardContent>
        </Card>
      )}

      {/* Sales / Supplier Orders Table */}
      {!appliedRange ? (
        <Card className="shadow-sm border-dashed border-border/80">
          <CardContent className="py-12 text-center text-muted-foreground flex flex-col items-center justify-center gap-2">
            <Filter className="size-8 text-muted-foreground/50 mb-1" />
            <p className="font-medium text-foreground">Nenhuma consulta realizada</p>
            <p className="text-xs max-w-sm">
              Selecione os parâmetros de período desejados acima e clique em{" "}
              <strong className="text-foreground">&quot;Filtrar Notas Fiscais&quot;</strong> para
              buscar{" "}
              {audience === "customer"
                ? "as Notas Fiscais de Saída emitidas no SAP B1."
                : "os Pedidos de Compra no SAP B1."}
            </p>
          </CardContent>
        </Card>
      ) : isLoadingList ? (
        <div className="flex flex-col items-center justify-center min-h-[300px] gap-3">
          <Loader2 className="size-8 animate-spin text-primary" />
          <p className="text-sm text-muted-foreground">
            Consultando documentos e contatos no SAP Service Layer...
          </p>
        </div>
      ) : listError ? (
        <Card className="border-destructive/30 bg-destructive/5">
          <CardContent className="py-6 text-center text-destructive text-sm font-medium flex flex-col items-center gap-2">
            <p>
              {listError instanceof Error
                ? listError.message
                : "Erro ao consultar SAP Service Layer."}
            </p>
            <Button variant="outline" size="sm" onClick={() => refetch()} className="mt-1">
              Tentar novamente
            </Button>
          </CardContent>
        </Card>
      ) : audience === "customer" ? (
        <SalesTable
          sales={sales}
          selected={selected}
          onToggleSelect={toggleSelect}
          onToggleSelectAll={toggleSelectAll}
          onRefreshContact={handleRefreshContact}
          refreshingCardCode={refreshingCardCode}
        />
      ) : (
        <Card className="shadow-sm border-border/60 overflow-hidden">
          <CardContent className="p-0 overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="w-10">
                    <Checkbox
                      checked={
                        purchaseOrders.filter((o) => o.orderStatus === "closed").length > 0 &&
                        selected.size ===
                          purchaseOrders.filter((o) => o.orderStatus === "closed").length
                      }
                      onCheckedChange={(checked) => {
                        if (checked) {
                          setSelected(
                            new Set(
                              purchaseOrders
                                .filter((o) => o.orderStatus === "closed")
                                .map((o) => o.docEntry),
                            ),
                          );
                        } else {
                          setSelected(new Set());
                        }
                      }}
                    />
                  </TableHead>
                  <TableHead>Nº Pedido</TableHead>
                  <TableHead>Data</TableHead>
                  <TableHead>Fornecedor</TableHead>
                  <TableHead>Contato</TableHead>
                  <TableHead>WhatsApp</TableHead>
                  <TableHead>Situação do Pedido</TableHead>
                  <TableHead>Pesquisa</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {purchaseOrders.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={8} className="text-center py-8 text-muted-foreground text-sm">
                      Nenhum pedido de compra encontrado no período selecionado.
                    </TableCell>
                  </TableRow>
                ) : (
                  purchaseOrders.map((po: SupplierPurchaseOrderRow) => {
                    const eligible = po.orderStatus === "closed";
                    return (
                      <TableRow key={po.docEntry} className={!eligible ? "opacity-60" : ""}>
                        <TableCell>
                          <Checkbox
                            checked={selected.has(po.docEntry)}
                            disabled={!eligible}
                            onCheckedChange={() => toggleSelect(po.docEntry)}
                          />
                        </TableCell>
                        <TableCell className="font-mono font-semibold text-xs">
                          #{po.docNum}
                        </TableCell>
                        <TableCell className="text-xs whitespace-nowrap">{po.docDate}</TableCell>
                        <TableCell className="text-xs">
                          <div className="font-medium">{po.cardName}</div>
                          <div className="text-[11px] text-muted-foreground font-mono">
                            {po.cardCode}
                          </div>
                        </TableCell>
                        <TableCell className="text-xs">{po.contactName || "—"}</TableCell>
                        <TableCell className="text-xs font-mono">{po.phone || "—"}</TableCell>
                        <TableCell>
                          <Badge
                            variant="outline"
                            className={`text-[10px] ${
                              eligible
                                ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-500/30"
                                : "bg-amber-500/10 text-amber-700 dark:text-amber-300 border-amber-500/30"
                            }`}
                          >
                            {po.orderStatusLabel}
                          </Badge>
                        </TableCell>
                        <TableCell>
                          {po.surveyStatus ? (
                            <Badge variant="secondary" className="text-[10px]">
                              {po.surveyStatus === "answered"
                                ? "Respondida"
                                : po.surveyStatus === "sent"
                                  ? "Enviada"
                                  : po.surveyStatus === "failed"
                                    ? "Falha"
                                    : "Pendente"}
                            </Badge>
                          ) : (
                            <span className="text-xs text-muted-foreground">—</span>
                          )}
                        </TableCell>
                      </TableRow>
                    );
                  })
                )}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      )}

      {/* Test Dispatch Modal */}
      <TestDispatchModal
        open={testModalOpen}
        onOpenChange={setTestModalOpen}
        templates={allTemplates}
        initialKind={audience === "supplier" ? "nps_fornecedor" : "nps"}
      />
    </div>
  );
}
