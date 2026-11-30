import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { supabase } from "@/integrations/supabase/client";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  getNormalizedCategory,
  isRelationshipCategory,
  type MessageTemplateItem,
} from "@/features/templates/types";
import { isRelationshipScheduleItem } from "@/features/schedules/components/SchedulesView";
import type { ScheduleItem } from "@/features/schedules/types";
import {
  Cake,
  CalendarClock,
  Clock,
  Database,
  HeartHandshake,
  MessageSquare,
  MessageSquareText,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  UserCheck,
} from "lucide-react";

export function RelationshipView() {
  const { data: templates = [] } = useQuery({
    queryKey: ["templates-list"],
    queryFn: async () => {
      const { data, error } = await supabase.from("message_templates").select("*");
      if (error) throw new Error(error.message);
      return (data ?? []) as MessageTemplateItem[];
    },
  });

  const { data: schedules = [] } = useQuery({
    queryKey: ["schedules-list"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("schedules")
        .select("*, message_templates(id, name)");
      if (error) throw new Error(error.message);
      return (data ?? []) as ScheduleItem[];
    },
  });

  const relTemplatesCount = templates.filter((t) =>
    isRelationshipCategory(getNormalizedCategory(t.type, t.name)),
  ).length;
  const relSchedulesCount = schedules.filter((s) => isRelationshipScheduleItem(s)).length;

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <div className="flex items-center gap-2 text-sm text-primary">
            <HeartHandshake className="size-4" /> Informações · Relacionamento Petruz
          </div>
            <h1 className="mt-1 text-2xl font-bold tracking-tight">
            Relacionamento com Clientes SAP
          </h1>
          <p className="text-sm text-muted-foreground">
            Diretrizes, regras de negócio no SAP e funcionamento dos disparos de relacionamento
            exclusivos via WhatsApp.
          </p>
        </div>
      </div>

      <div className="flex flex-wrap gap-3">
        <Link
          to="/agendamentos"
          className="rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground hover:opacity-90"
        >
          Gerenciar agendamentos
        </Link>
        <Link
          to="/templates"
          className="rounded-md border px-4 py-2 text-sm font-medium hover:bg-accent"
        >
          Gerenciar modelos WhatsApp
        </Link>
        <Link
          to="/configuracoes"
          className="rounded-md border px-4 py-2 text-sm font-medium hover:bg-accent"
        >
          Configurar regra SAP
        </Link>
      </div>

      {/* Resumo Centralizado */}
      <div className="grid gap-4 sm:grid-cols-3">
        <Card>
          <CardContent className="flex items-center gap-4 p-5">
            <div className="rounded-lg bg-primary/10 p-3 text-primary">
              <MessageSquare className="size-5" />
            </div>
            <div>
              <p className="text-sm text-muted-foreground">Modelos de Relacionamento</p>
              <p className="text-2xl font-bold">{relTemplatesCount}</p>
              <p className="text-xs text-muted-foreground">Cadastrados em Modelos WhatsApp</p>
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="flex items-center gap-4 p-5">
            <div className="rounded-lg bg-primary/10 p-3 text-primary">
              <CalendarClock className="size-5" />
            </div>
            <div>
              <p className="text-sm text-muted-foreground">Agendamentos de Relacionamento</p>
              <p className="text-2xl font-bold">{relSchedulesCount}</p>
              <p className="text-xs text-muted-foreground">Gerenciados na Central de Agendamentos</p>
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="flex items-center gap-4 p-5">
            <div className="rounded-lg bg-emerald-500/10 p-3 text-emerald-500">
              <ShieldCheck className="size-5" />
            </div>
            <div>
              <p className="text-sm text-muted-foreground">Canal de Disparo</p>
              <p className="text-2xl font-bold">100% WhatsApp</p>
              <p className="text-xs text-muted-foreground">Integração oficial Zenvia & SAP</p>
            </div>
          </CardContent>
        </Card>
      </div>

      <div className="grid gap-4 md:grid-cols-2">
        <Card className="border-primary/20">
          <CardHeader>
            <div className="flex items-center gap-2.5">
              <div className="rounded-lg bg-primary/10 p-2 text-primary">
                <HeartHandshake className="size-5" />
              </div>
              <div>
                <CardTitle className="text-base">
                  Frentes de Relacionamento via WhatsApp
                </CardTitle>
                <CardDescription>
                  Todos os modelos e agendamentos destas 4 frentes são cadastrados de forma
                  centralizada em Modelos WhatsApp e Agendamentos
                </CardDescription>
              </div>
            </div>
          </CardHeader>
          <CardContent className="space-y-4 text-sm">
            <div className="rounded-lg border border-border p-3.5 space-y-1">
              <div className="flex items-center justify-between">
                <span className="font-semibold flex items-center gap-2">
                  <RotateCcw className="size-4 text-primary" />
                  1. Reativação de Clientes Inativos (Winback)
                </span>
                <Badge variant="outline">30 a 730 dias</Badge>
              </div>
              <p className="text-muted-foreground">
                Identifica parceiros comerciais sem compras recentes no SAP Business One (janela
                configurável, padrão 120 dias) para disparo de mensagem de reativação via WhatsApp.
              </p>
            </div>

            <div className="rounded-lg border border-border p-3.5 space-y-1">
              <div className="flex items-center justify-between">
                <span className="font-semibold flex items-center gap-2">
                  <Cake className="size-4 text-primary" />
                  2. Aniversário do Cliente (Contato SAP)
                </span>
                <Badge variant="outline">WhatsApp</Badge>
              </div>
              <p className="text-muted-foreground">
                Disparo automático via WhatsApp para felicitar o contato principal do parceiro pela
                data de nascimento registrada no SAP.
              </p>
            </div>

            <div className="rounded-lg border border-border p-3.5 space-y-1">
              <div className="flex items-center justify-between">
                <span className="font-semibold flex items-center gap-2">
                  <Sparkles className="size-4 text-primary" />
                  3. Aniversário da Empresa Parceira
                </span>
                <Badge variant="outline">Parceiro B2B</Badge>
              </div>
              <p className="text-muted-foreground">
                Reconhecimento institucional enviado no WhatsApp do parceiro pela data de fundação
                da empresa cliente (<code>{"{{cliente}}"}</code>).
              </p>
            </div>

            <div className="rounded-lg border border-border p-3.5 space-y-1">
              <div className="flex items-center justify-between">
                <span className="font-semibold flex items-center gap-2">
                  <MessageSquareText className="size-4 text-primary" />
                  4. Mensagens Pontuais / Campanhas
                </span>
                <Badge variant="outline">WhatsApp</Badge>
              </div>
              <p className="text-muted-foreground">
                Comunicados e ações de relacionamento via WhatsApp utilizando templates homologados
                na Zenvia/Meta.
              </p>
            </div>
          </CardContent>
        </Card>

        <Card className="border-emerald-500/20">
          <CardHeader>
            <div className="flex items-center gap-2.5">
              <div className="rounded-lg bg-emerald-500/10 p-2 text-emerald-500">
                <ShieldCheck className="size-5" />
              </div>
              <div>
                <CardTitle className="text-base">
                  Governança, Consentimento SAP e Segurança
                </CardTitle>
                <CardDescription>
                  Regras aplicadas a todos os disparos WhatsApp (NPS e Relacionamento)
                </CardDescription>
              </div>
            </div>
          </CardHeader>
          <CardContent className="space-y-4 text-sm">
            <div className="rounded-lg border border-border p-3.5 space-y-1">
              <span className="font-semibold flex items-center gap-2">
                <UserCheck className="size-4 text-emerald-500" />
                Consentimento e Opt-Out no SAP (<code>U_RecebePesquisa</code>)
              </span>
              <p className="text-muted-foreground">
                Antes de qualquer disparo via WhatsApp, o servidor valida o campo{" "}
                <code>U_RecebePesquisa</code> diretamente no SAP Service Layer. Caso o cliente envie{" "}
                <em>&quot;Sair&quot;</em>, <em>&quot;Parar&quot;</em> ou <em>&quot;2&quot;</em> no
                WhatsApp, o descadastro é gravado automaticamente no SAP — com proteção contra
                ambiguidade quando um mesmo telefone estiver associado a mais de um{" "}
                <code>CardCode</code>.
              </p>
            </div>

            <div className="rounded-lg border border-border p-3.5 space-y-1">
              <span className="font-semibold flex items-center gap-2">
                <Database className="size-4 text-emerald-500" />
                Cadastros e Agendamentos Centralizados
              </span>
              <p className="text-muted-foreground">
                Para evitar duplicidade operacional, todos os textos e templates Zenvia são
                cadastrados em <strong>Modelos de Mensagens</strong> e todas as rotinas automáticas
                (tanto de NPS quanto de Relacionamento) são gerenciadas na{" "}
                <strong>Central de Agendamentos</strong>.
              </p>
            </div>

            <div className="rounded-lg border border-border p-3.5 space-y-1">
              <span className="font-semibold flex items-center gap-2">
                <Clock className="size-4 text-emerald-500" />
                Janela Estrita de Horário Comercial e Dias Úteis
              </span>
              <p className="text-muted-foreground">
                Todos os agendamentos executam exclusivamente em dias úteis (Segunda a Sexta, exceto
                feriados nacionais) dentro do horário comercial das <strong>08:00 às 18:00</strong>{" "}
                (fuso <code>America/Belem</code>).
              </p>
            </div>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
