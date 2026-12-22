import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { getDashboardMetrics } from "../dashboard.functions";
import { MetricCards } from "./MetricCards";
import { ScoreDistributionChart } from "./ScoreDistributionChart";
import { NpsCategoryChart } from "./NpsCategoryChart";
import { TimelineChart } from "./TimelineChart";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  BarChart,
  Bar,
  LabelList,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
} from "recharts";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  BarChart3,
  Cake,
  Calendar,
  CheckCircle2,
  Factory,
  Loader2,
  MessageCircle,
  MessageSquareText,
  RotateCcw,
  Send,
  ShoppingBag,
  TrendingUp,
} from "lucide-react";
import type { DashboardCategoryKey } from "../types";

const CATEGORY_TABS: Array<{
  key: DashboardCategoryKey;
  title: string;
  subtitle: string;
  icon: typeof BarChart3;
}> = [
  {
    key: "nps",
    title: "NPS (Satisfação)",
    subtitle: "Pesquisas pós-venda e evolução de notas",
    icon: BarChart3,
  },
  {
    key: "winback",
    title: "Dias sem Comprar",
    subtitle: "Reativação de clientes inativos e recorrência SAP",
    icon: RotateCcw,
  },
  {
    key: "birthday",
    title: "Mensagens de Aniversário",
    subtitle: "Felicitações ao cliente e aniversário da empresa",
    icon: Cake,
  },
  {
    key: "campaigns",
    title: "Outras Campanhas",
    subtitle: "Comunicados pontuais e ações de relacionamento",
    icon: MessageSquareText,
  },
];

const currencyFormatter = new Intl.NumberFormat("pt-BR", {
  style: "currency",
  currency: "BRL",
});

export function DashboardView() {
  const fetchMetrics = useServerFn(getDashboardMetrics);
  const [audienceTab, setAudienceTab] = useState<"customer" | "supplier">("customer");
  const [selectedCategory, setSelectedCategory] = useState<DashboardCategoryKey>("nps");

  const {
    data: metrics,
    isLoading,
    isError,
    error,
    refetch,
  } = useQuery({
    queryKey: ["dashboard-metrics"],
    queryFn: () => fetchMetrics(),
    staleTime: 30_000,
    refetchInterval: 60_000,
  });

  if (isLoading) {
    return (
      <div className="flex flex-col items-center justify-center min-h-[400px] gap-3">
        <Loader2 className="size-8 animate-spin text-primary" />
        <p className="text-sm text-muted-foreground">Carregando indicadores do Painel Geral...</p>
      </div>
    );
  }

  if (isError || !metrics) {
    return (
      <Card className="border-destructive/40 bg-destructive/5">
        <CardContent className="flex flex-col items-center justify-center py-12 text-center gap-3">
          <p className="text-sm font-semibold text-destructive">
            {error instanceof Error
              ? error.message
              : "Não foi possível carregar os indicadores do Painel Geral."}
          </p>
          <button
            type="button"
            onClick={() => refetch()}
            className="px-3.5 py-1.5 rounded-md bg-primary text-primary-foreground text-xs font-medium hover:opacity-90"
          >
            Tentar Novamente
          </button>
        </CardContent>
      </Card>
    );
  }

  const effectiveCategory: DashboardCategoryKey =
    audienceTab === "supplier" ? "nps_supplier" : selectedCategory;
  const activeMetrics = metrics.categories?.[effectiveCategory] ?? metrics;

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div className="flex flex-col gap-1">
          <h1 className="text-2xl font-bold tracking-tight">Painel Geral</h1>
          <p className="text-sm text-muted-foreground">
            {audienceTab === "customer"
              ? "Acompanhe em tempo real os resultados de NPS Cliente, Dias sem Comprar, Aniversário e Outras Campanhas."
              : "Acompanhe em tempo real o Índice NPS, respostas e distribuição de notas dos Fornecedores (escala 0 a 10)."}
          </p>
        </div>

        <Tabs
          value={audienceTab}
          onValueChange={(v) => setAudienceTab(v as "customer" | "supplier")}
        >
          <TabsList className="h-9">
            <TabsTrigger value="customer" className="text-xs gap-1.5">
              <BarChart3 className="size-3.5" />
              NPS Cliente
            </TabsTrigger>
            <TabsTrigger value="supplier" className="text-xs gap-1.5">
              <Factory className="size-3.5" />
              NPS Fornecedor
            </TabsTrigger>
          </TabsList>
        </Tabs>
      </div>

      {/* Category Selector Cards (Customer mode only; Supplier mode focuses directly on NPS Fornecedor) */}
      {audienceTab === "customer" && (
        <div className="grid gap-3 grid-cols-1 sm:grid-cols-2 lg:grid-cols-4">
        {CATEGORY_TABS.map((tab) => {
          const Icon = tab.icon;
          const catData = metrics.categories?.[tab.key];
          const isSelected = selectedCategory === tab.key;
          return (
            <button
              key={tab.key}
              type="button"
              onClick={() => setSelectedCategory(tab.key)}
              className={`flex flex-col justify-between rounded-xl border p-4 text-left transition-all cursor-pointer ${
                isSelected
                  ? "border-primary bg-primary/10 shadow-sm ring-1 ring-primary/30"
                  : "border-border/60 bg-card hover:border-primary/40 hover:bg-accent/30"
              }`}
            >
              <div className="flex items-start justify-between gap-2 w-full">
                <div className="flex items-center gap-2.5">
                  <div
                    className={`p-2 rounded-lg ${
                      isSelected
                        ? "bg-primary text-primary-foreground"
                        : "bg-muted text-muted-foreground"
                    }`}
                  >
                    <Icon className="size-4" />
                  </div>
                  <div>
                    <div className="font-semibold text-sm text-foreground">{tab.title}</div>
                    <div className="text-[11px] text-muted-foreground line-clamp-1">
                      {tab.subtitle}
                    </div>
                  </div>
                </div>
              </div>

              <div className="mt-3 pt-2.5 border-t border-border/50 flex items-center justify-between text-xs w-full">
                <span className="text-muted-foreground">
                  <strong className="text-foreground">{catData?.sent ?? 0}</strong> enviados
                </span>
                {tab.key === "winback" ? (
                  <Badge
                    variant="outline"
                    className="bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/20 text-[10px]"
                  >
                    <ShoppingBag className="size-3 mr-1" />
                    {catData?.recurrenceClientsCount ?? 0} recompraram
                  </Badge>
                ) : tab.key === "birthday" || tab.key === "campaigns" ? (
                  <Badge variant="outline" className="text-[10px]">
                    <Calendar className="size-3 mr-1 text-primary" />
                    {catData?.sentCurrentMonth ?? 0} no mês vigente
                  </Badge>
                ) : (
                  <Badge variant="outline" className="text-[10px]">
                    <CheckCircle2 className="size-3 mr-1 text-emerald-500" />
                    {catData?.answered ?? 0} avaliações
                  </Badge>
                )}
              </div>
            </button>
          );
        })}
        </div>
      )}

      {/* Mensagens de Aniversário e Outras Campanhas: Totais do Mês Vigente, Geral de Envios, Contador de Acessos pelo Link e Gráfico de Barras por Mês do Ano Vigente */}
      {effectiveCategory === "birthday" || effectiveCategory === "campaigns" ? (
        <div className="space-y-6">
          {/* Barra de Efetividade por Link Rastreável ({{link_interacao}}) */}
          <Card className="shadow-sm border-emerald-500/25 bg-emerald-500/5">
            <CardContent className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 p-4">
              <div className="flex items-center gap-3">
                <div className="p-2.5 rounded-xl bg-emerald-500/15 text-emerald-500">
                  <MessageCircle className="size-5" />
                </div>
                <div>
                  <div className="text-sm font-semibold text-foreground">
                    Interações por Link Rastreável (<code>{"{{link_interacao}}"}</code>) —{" "}
                    {selectedCategory === "birthday"
                      ? "Mensagens de Aniversário"
                      : "Outras Campanhas"}
                  </div>
                  <div className="text-xs text-muted-foreground">
                    {selectedCategory === "birthday"
                      ? "Contabiliza quantos aniversariantes clicaram no link enviado na mensagem de WhatsApp para estimar a efetividade."
                      : "Contabiliza quantos destinatários clicaram no link enviado na campanha de WhatsApp para estimar a efetividade."}
                  </div>
                </div>
              </div>
              <div className="flex items-center gap-3">
                <div className="rounded-xl bg-background/80 border border-border px-3.5 py-2 text-center">
                  <div className="text-xl font-bold text-emerald-600 dark:text-emerald-400">
                    {activeMetrics.linkClicksTotal}
                  </div>
                  <div className="text-[11px] text-muted-foreground">Cliques Totais</div>
                </div>
                <div className="rounded-xl bg-background/80 border border-border px-3.5 py-2 text-center">
                  <div className="text-xl font-bold text-emerald-600 dark:text-emerald-400">
                    {activeMetrics.linkClicksUnique ?? activeMetrics.interacted}
                  </div>
                  <div className="text-[11px] text-muted-foreground">Cliques Únicos</div>
                </div>
                <div className="rounded-xl bg-background/80 border border-border px-3.5 py-2 text-center">
                  <div className="text-xl font-bold text-primary">
                    {activeMetrics.sent > 0
                      ? Math.round((activeMetrics.interacted / activeMetrics.sent) * 100)
                      : 0}
                    %
                  </div>
                  <div className="text-[11px] text-muted-foreground">Efetividade</div>
                </div>
              </div>
            </CardContent>
          </Card>

          <div className="grid gap-6 md:grid-cols-2">
            {/* Gráfico 1: Totais de Envios do Mês Vigente */}
            <Card className="shadow-sm border-border/60">
              <CardHeader className="pb-2">
                <div className="flex items-center justify-between">
                  <div>
                    <CardTitle className="text-base font-semibold">
                      Totais de Envios do Mês Vigente
                    </CardTitle>
                    <CardDescription>
                      {selectedCategory === "birthday"
                        ? "Mensagens de aniversário enviadas por dia no mês atual"
                        : "Mensagens de campanhas enviadas por dia no mês atual"}
                    </CardDescription>
                  </div>
                  <div className="flex items-center gap-2 rounded-xl bg-primary/10 px-3.5 py-2 text-primary">
                    <Calendar className="size-4" />
                    <span className="text-xl font-bold">{activeMetrics.sentCurrentMonth}</span>
                    <span className="text-xs font-medium">no mês</span>
                  </div>
                </div>
              </CardHeader>
              <CardContent>
                <div className="h-[260px] w-full pt-2">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart
                      data={activeMetrics.currentMonthSentChart}
                      margin={{ top: 20, right: 10, left: -20, bottom: 0 }}
                    >
                      <CartesianGrid strokeDasharray="3 3" vertical={false} opacity={0.3} />
                      <XAxis dataKey="date" stroke="#888888" fontSize={12} tickLine={false} />
                      <YAxis
                        stroke="#888888"
                        fontSize={12}
                        tickLine={false}
                        allowDecimals={false}
                      />
                      <Tooltip
                        contentStyle={{
                          backgroundColor: "rgba(255, 255, 255, 0.95)",
                          borderRadius: "8px",
                          border: "1px solid #e2e8f0",
                        }}
                      />
                      <Bar dataKey="Envios" fill="#8b5cf6" radius={[6, 6, 0, 0]}>
                        <LabelList
                          dataKey="Envios"
                          position="top"
                          fill="#8b5cf6"
                          fontSize={11}
                          fontWeight={600}
                          formatter={(val: number) => (val > 0 ? val : "")}
                        />
                      </Bar>
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              </CardContent>
            </Card>

            {/* Gráfico 2: Total Geral de Envios & Quantitativo por Mês do Ano Vigente */}
            <Card className="shadow-sm border-border/60">
              <CardHeader className="pb-2">
                <div className="flex items-center justify-between">
                  <div>
                    <CardTitle className="text-base font-semibold">
                      Geral de Envios — Por Mês do Ano Vigente ({new Date().getFullYear()})
                    </CardTitle>
                    <CardDescription>
                      {selectedCategory === "birthday"
                        ? "Quantitativo mensal de mensagens de aniversário enviadas no ano vigente e total geral acumulado"
                        : "Quantitativo mensal de outras campanhas enviadas no ano vigente e total geral acumulado"}
                    </CardDescription>
                  </div>
                  <div className="flex items-center gap-2 rounded-xl bg-blue-500/10 px-3.5 py-2 text-blue-500">
                    <Send className="size-4" />
                    <span className="text-xl font-bold">{activeMetrics.sent}</span>
                    <span className="text-xs font-medium">no geral</span>
                  </div>
                </div>
              </CardHeader>
              <CardContent>
                <div className="h-[260px] w-full pt-2">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart
                      data={activeMetrics.generalSentChart}
                      margin={{ top: 20, right: 10, left: -20, bottom: 0 }}
                    >
                      <CartesianGrid strokeDasharray="3 3" vertical={false} opacity={0.3} />
                      <XAxis dataKey="period" stroke="#888888" fontSize={12} tickLine={false} />
                      <YAxis
                        stroke="#888888"
                        fontSize={12}
                        tickLine={false}
                        allowDecimals={false}
                      />
                      <Tooltip
                        contentStyle={{
                          backgroundColor: "rgba(255, 255, 255, 0.95)",
                          borderRadius: "8px",
                          border: "1px solid #e2e8f0",
                        }}
                      />
                      <Bar dataKey="Envios" fill="#3b82f6" radius={[6, 6, 0, 0]}>
                        <LabelList
                          dataKey="Envios"
                          position="top"
                          fill="#3b82f6"
                          fontSize={11}
                          fontWeight={600}
                        />
                      </Bar>
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              </CardContent>
            </Card>
          </div>
        </div>
      ) : (
        <>
          {/* Metric summary cards for NPS, Dias sem Comprar, and Outras Campanhas */}
          {selectedCategory === "nps" && (
            <Card className="shadow-sm border-border/60">
              <CardHeader className="pb-2">
                <CardTitle className="text-base font-semibold">Média por pergunta</CardTitle>
                <CardDescription>Notas de 1 a 10 da pesquisa de satisfação</CardDescription>
              </CardHeader>
              <CardContent className="grid gap-4 grid-cols-2 md:grid-cols-3 lg:grid-cols-6">
                {activeMetrics.questionAverages.map((q) => (
                  <div key={q.label}>
                    <div className="text-2xl font-bold">
                      {q.average?.toLocaleString("pt-BR") ?? "—"}
                    </div>
                    <div className="text-xs font-medium">{q.label}</div>
                    <div className="text-[11px] text-muted-foreground">
                      {q.count} {q.count === 1 ? "resposta" : "respostas"}
                    </div>
                  </div>
                ))}
              </CardContent>
            </Card>
          )}
          <MetricCards metrics={activeMetrics} />

          {/* NPS Specific Charts when NPS is selected */}
          {selectedCategory === "nps" && (
            <div className="grid gap-6 md:grid-cols-2">
              <ScoreDistributionChart data={activeMetrics.scoreDistribution} />
              <NpsCategoryChart data={activeMetrics.npsCategories} />
            </div>
          )}

          {/* Historical Timeline */}
          <TimelineChart
            data={activeMetrics.timelineData}
            showRecurrence={selectedCategory === "winback"}
          />
        </>
      )}

      {/* Recurrence Section: ONLY inside "Dias sem Comprar" (winback) */}
      {selectedCategory === "winback" && (
        <Card className="shadow-sm border-emerald-500/25">
          <CardHeader className="pb-3">
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
              <div className="flex items-center gap-2.5">
                <div className="p-2 rounded-lg bg-emerald-500/10 text-emerald-500">
                  <TrendingUp className="size-5" />
                </div>
                <div>
                  <CardTitle className="text-base font-semibold">
                    Recorrência Pós-Mensagem — Clientes cuja Data de Compra no SAP Mudou
                  </CardTitle>
                  <CardDescription>
                    Mede se, desde o dia em que a mensagem de &quot;Dias sem Comprar&quot; foi
                    enviada via WhatsApp, a data de compra do cliente no SAP mudou (indicando que o
                    cliente voltou a comprar).
                  </CardDescription>
                </div>
              </div>
              <div className="flex items-center gap-2">
                <Badge className="bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30">
                  {activeMetrics.recurrenceClientsCount} clientes voltaram a comprar (
                  {activeMetrics.recurrenceRate}%)
                </Badge>
                <Badge variant="outline">
                  {activeMetrics.recurrenceOrdersCount} novas NFs •{" "}
                  {currencyFormatter.format(activeMetrics.recurrenceRevenue)}
                </Badge>
              </div>
            </div>
          </CardHeader>
          <CardContent>
            {activeMetrics.recentRecurrences.length === 0 ? (
              <div className="rounded-lg border border-dashed border-border p-8 text-center text-sm text-muted-foreground">
                Nenhum cliente contatado em <strong>Dias sem Comprar</strong> teve alteração na data
                de compra no SAP até o momento. Assim que o cliente realizar um novo pedido no SAP
                após a data do disparo via WhatsApp, ele será listado aqui automaticamente.
              </div>
            ) : (
              <div className="rounded-md border border-border overflow-hidden">
                <Table>
                  <TableHeader className="bg-muted/50">
                    <TableRow>
                      <TableHead>Cliente</TableHead>
                      <TableHead>Data da Mensagem WhatsApp</TableHead>
                      <TableHead>Nova Compra no SAP (NF)</TableHead>
                      <TableHead>Nova Data de Compra SAP</TableHead>
                      <TableHead>Tempo até Recompra</TableHead>
                      <TableHead className="text-right">Valor da Nova Compra</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {activeMetrics.recentRecurrences.map((item) => (
                      <TableRow key={`${item.surveyId}-${item.newDocNum}`}>
                        <TableCell>
                          <div className="font-medium text-sm">{item.cardName}</div>
                          <div className="text-xs text-muted-foreground">{item.cardCode}</div>
                        </TableCell>
                        <TableCell className="text-xs font-mono">
                          {new Date(item.sentAt).toLocaleDateString("pt-BR", {
                            timeZone: "America/Belem",
                          })}
                        </TableCell>
                        <TableCell className="font-semibold">
                          NF #{item.newDocNum ?? "—"}
                        </TableCell>
                        <TableCell className="text-xs font-mono">
                          {new Date(`${item.newInvoiceDate}T12:00:00Z`).toLocaleDateString(
                            "pt-BR",
                            {
                              timeZone: "America/Belem",
                            },
                          )}
                        </TableCell>
                        <TableCell>
                          <Badge
                            variant="outline"
                            className="bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/20 text-xs"
                          >
                            {item.daysToPurchase === 0
                              ? "No mesmo dia"
                              : `${item.daysToPurchase} dia(s) após mensagem`}
                          </Badge>
                        </TableCell>
                        <TableCell className="text-right font-mono font-semibold text-emerald-600 dark:text-emerald-400">
                          {currencyFormatter.format(item.newInvoiceTotal)}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            )}
          </CardContent>
        </Card>
      )}
    </div>
  );
}
