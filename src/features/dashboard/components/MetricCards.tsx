import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Send,
  CheckCircle2,
  AlertTriangle,
  Sparkles,
  ShoppingBag,
  MessageCircle,
} from "lucide-react";
import type { CategoryMetrics } from "../types";

interface MetricCardsProps {
  metrics: CategoryMetrics;
}

const currencyFormatter = new Intl.NumberFormat("pt-BR", {
  style: "currency",
  currency: "BRL",
});

export function MetricCards({ metrics }: MetricCardsProps) {
  const isNps = metrics.category === "nps";
  const isWinback = metrics.category === "winback";

  const npsColor =
    metrics.nps == null
      ? "text-muted-foreground"
      : metrics.nps >= 50
        ? "text-emerald-500"
        : metrics.nps >= 0
          ? "text-amber-500"
          : "text-rose-500";

  return (
    <div className="grid gap-4 grid-cols-1 sm:grid-cols-2 lg:grid-cols-4">
      {/* Card 1: NPS Score (when NPS), Compra Nova / Recorrência (ONLY when Dias sem Comprar), or Taxa de Retorno (when Aniversário / Campanhas) */}
      {isNps ? (
        <Card className="shadow-sm border-border/60 hover:shadow-md transition-shadow">
          <CardHeader className="flex flex-row items-center justify-between pb-2">
            <CardTitle className="text-sm font-medium text-muted-foreground">
              Índice NPS Geral
            </CardTitle>
            <div className="p-2 rounded-lg bg-primary/10">
              <Sparkles className="size-4 text-primary" />
            </div>
          </CardHeader>
          <CardContent>
            <div className={`text-3xl font-bold ${npsColor}`}>
              {metrics.nps != null ? `${metrics.nps > 0 ? `+${metrics.nps}` : metrics.nps}` : "—"}
            </div>
            <p className="text-xs text-muted-foreground mt-1">
              {metrics.answered} respostas • {metrics.responseRate}% taxa de conversão
            </p>
          </CardContent>
        </Card>
      ) : isWinback ? (
        <Card className="shadow-sm border-emerald-500/30 bg-emerald-500/5 hover:shadow-md transition-shadow">
          <CardHeader className="flex flex-row items-center justify-between pb-2">
            <CardTitle className="text-sm font-semibold text-emerald-700 dark:text-emerald-300">
              Compra Nova (Recorrência SAP)
            </CardTitle>
            <div className="p-2 rounded-lg bg-emerald-500/15">
              <ShoppingBag className="size-4 text-emerald-500" />
            </div>
          </CardHeader>
          <CardContent>
            <div className="flex items-baseline gap-2">
              <span className="text-3xl font-bold tracking-tight text-emerald-600 dark:text-emerald-400">
                {metrics.recurrenceClientsCount}
              </span>
              <span className="text-xs font-semibold text-emerald-600/80 dark:text-emerald-400/80">
                ({metrics.recurrenceRate}% voltaram a comprar)
              </span>
            </div>
            <p className="text-xs text-muted-foreground mt-1">
              Data de compra mudou no SAP • {metrics.recurrenceOrdersCount} novas NFs (
              {currencyFormatter.format(metrics.recurrenceRevenue)})
            </p>
          </CardContent>
        </Card>
      ) : (
        <Card className="shadow-sm border-border/60 hover:shadow-md transition-shadow">
          <CardHeader className="flex flex-row items-center justify-between pb-2">
            <CardTitle className="text-sm font-medium text-muted-foreground">
              Efetividade (Cliques / Interação)
            </CardTitle>
            <div className="p-2 rounded-lg bg-primary/10">
              <Sparkles className="size-4 text-primary" />
            </div>
          </CardHeader>
          <CardContent>
            <div className="text-3xl font-bold text-primary">
              {metrics.sent > 0 ? Math.round((metrics.interacted / metrics.sent) * 100) : 0}%
            </div>
            <p className="text-xs text-muted-foreground mt-1">
              Clientes que clicaram no link ou interagiram
            </p>
          </CardContent>
        </Card>
      )}

      {/* Card 2: Disparos WhatsApp */}
      <Card className="shadow-sm border-border/60 hover:shadow-md transition-shadow">
        <CardHeader className="flex flex-row items-center justify-between pb-2">
          <CardTitle className="text-sm font-medium text-muted-foreground">
            Disparos WhatsApp
          </CardTitle>
          <div className="p-2 rounded-lg bg-blue-500/10">
            <Send className="size-4 text-blue-500" />
          </div>
        </CardHeader>
        <CardContent>
          <div className="text-3xl font-bold tracking-tight">{metrics.sent}</div>
          <p className="text-xs text-muted-foreground mt-1">{metrics.sentToday} enviados hoje</p>
        </CardContent>
      </Card>

      {/* Card 3: Avaliações Recebidas (NPS) ou Acessos no Link / Interações (Relacionamento) */}
      <Card className="shadow-sm border-border/60 hover:shadow-md transition-shadow">
        <CardHeader className="flex flex-row items-center justify-between pb-2">
          <CardTitle className="text-sm font-medium text-muted-foreground">
            {isNps ? "Avaliações Recebidas" : "Acessos no Link / Interações"}
          </CardTitle>
          <div className="p-2 rounded-lg bg-emerald-500/10">
            {isNps ? (
              <CheckCircle2 className="size-4 text-emerald-500" />
            ) : (
              <MessageCircle className="size-4 text-emerald-500" />
            )}
          </div>
        </CardHeader>
        <CardContent>
          <div className="text-3xl font-bold tracking-tight text-emerald-600 dark:text-emerald-400">
            {isNps
              ? metrics.answered
              : metrics.linkClicksTotal > 0
                ? metrics.linkClicksTotal
                : metrics.interacted}
          </div>
          <p className="text-xs text-muted-foreground mt-1">
            {isNps
              ? `${metrics.promoters} Promotores • ${metrics.neuters} Neutros • ${metrics.detractors} Detratores`
              : `${metrics.linkClicksTotal} cliques no link • ${metrics.interacted} cliente(s) interagiram`}
          </p>
        </CardContent>
      </Card>

      {/* Card 4: Falhas de Envio */}
      <Card className="shadow-sm border-border/60 hover:shadow-md transition-shadow">
        <CardHeader className="flex flex-row items-center justify-between pb-2">
          <CardTitle className="text-sm font-medium text-muted-foreground">
            Falhas de Envio
          </CardTitle>
          <div className="p-2 rounded-lg bg-rose-500/10">
            <AlertTriangle className="size-4 text-rose-500" />
          </div>
        </CardHeader>
        <CardContent>
          <div className="text-3xl font-bold tracking-tight text-rose-600 dark:text-rose-400">
            {metrics.failed}
          </div>
          <p className="text-xs text-muted-foreground mt-1">
            Contatos sem celular ou com erro de envio
          </p>
        </CardContent>
      </Card>
    </div>
  );
}
