import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { supabase } from "@/integrations/supabase/client";
import {
  createSchedule,
  toggleSchedule,
  updateScheduleTime,
  deleteSchedule,
  previewOneOffCampaign,
} from "../schedules.functions";
import { ScheduleModal } from "./ScheduleModal";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Switch } from "@/components/ui/switch";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { toast } from "sonner";
import { Plus, Trash2, CalendarClock, Loader2, Eye, CheckCircle2 } from "lucide-react";
import { formatLocalizedDateTime } from "@/core/utils/date.utils";
import type {
  ScheduleItem,
  ScheduleExecutionSummary,
  OneOffCampaignPreviewResult,
} from "../types";

export function isRelationshipScheduleItem(sch: ScheduleItem): boolean {
  if (sch.period?.startsWith("rel:")) return true;
  return /\[(REATIVA|ANIVERS|PONTUAL)/i.test(sch.name || "");
}

function getScheduleTypeBadge(sch: ScheduleItem): { label: string; isRelationship: boolean } {
  const p = sch.period || "";
  const n = (sch.name || "").toUpperCase();

  if (p.startsWith("rel:winback") || n.includes("[REATIVA")) {
    const daysMatch = p.match(/rel:winback:(\d+)/) || n.match(/(\d+)\s*D/i);
    const days = daysMatch ? daysMatch[1] : "120";
    return { label: `🔄 Reativação (${days} dias sem compra)`, isRelationship: true };
  }
  if (p === "rel:customer_birthday" || n.includes("[ANIVERSÁRIO CLIENTE]")) {
    return { label: "🎂 Relacionamento · Aniversário do Cliente", isRelationship: true };
  }
  if (p === "rel:company_anniversary" || n.includes("[ANIVERSÁRIO EMPRESA]")) {
    return { label: "🎉 Relacionamento · Aniversário da Empresa", isRelationship: true };
  }
  if (p === "rel:one_off" || n.includes("[PONTUAL]")) {
    return { label: "💬 Relacionamento · Mensagem Pontual", isRelationship: true };
  }

  if (p === "yesterday") return { label: "📊 NPS · Ontem (Vendas D-1)", isRelationship: false };
  if (p === "day" || p === "today")
    return { label: "📊 NPS · Hoje (Vendas D-0)", isRelationship: false };
  if (p.startsWith("week:")) {
    const d = p.split(":")[1];
    const map: Record<string, string> = {
      "1": "📊 NPS · Toda Segunda-feira",
      "2": "📊 NPS · Toda Terça-feira",
      "3": "📊 NPS · Toda Quarta-feira",
      "4": "📊 NPS · Toda Quinta-feira",
      "5": "📊 NPS · Toda Sexta-feira",
    };
    return { label: map[d] || "📊 NPS · Semanal", isRelationship: false };
  }
  if (p === "week") return { label: "📊 NPS · Toda Sexta-feira", isRelationship: false };
  if (p.startsWith("month:")) {
    const d = p.split(":")[1];
    return { label: `📊 NPS · Todo dia ${d} do mês`, isRelationship: false };
  }
  if (p === "month") return { label: "📊 NPS · Mensal", isRelationship: false };
  return { label: `📊 NPS · ${p}`, isRelationship: false };
}

export function SchedulesView() {
  const qc = useQueryClient();
  const [modalOpen, setModalOpen] = useState(false);
  const [filterTab, setFilterTab] = useState<"all" | "nps" | "relacionamento">("all");

  // Activation preview state for existing one-off campaigns (Item 8)
  const [activatingSchedule, setActivatingSchedule] = useState<ScheduleItem | null>(null);
  const [activationPreview, setActivationPreview] = useState<OneOffCampaignPreviewResult | null>(
    null,
  );
  const [isPreviewLoading, setIsPreviewLoading] = useState(false);

  const createSchFn = useServerFn(createSchedule);
  const toggleSchFn = useServerFn(toggleSchedule);
  const updateTimeFn = useServerFn(updateScheduleTime);
  const deleteSchFn = useServerFn(deleteSchedule);
  const previewCampaignFn = useServerFn(previewOneOffCampaign);

  const { data: schedules = [], isLoading } = useQuery({
    queryKey: ["schedules-list"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("schedules")
        .select("*, message_templates(id, name)")
        .order("created_at", { ascending: false });
      if (error) throw new Error(error.message);
      return (data ?? []) as unknown as ScheduleItem[];
    },
  });

  // Also fetch recent schedule_execution system_logs as fallback when last_execution_summary column is not migrated yet
  const { data: executionLogsBySchedule = new Map<string, ScheduleExecutionSummary>() } = useQuery({
    queryKey: ["schedule-execution-summaries"],
    queryFn: async () => {
      const { data } = await supabase
        .from("system_logs")
        .select("details, created_at")
        .eq("category", "schedule_execution")
        .order("created_at", { ascending: false })
        .limit(100);

      const map = new Map<string, ScheduleExecutionSummary>();
      for (const row of data ?? []) {
        if (!row.details) continue;
        try {
          const parsed = JSON.parse(row.details) as ScheduleExecutionSummary;
          const key = parsed.scheduleId || parsed.schedule;
          if (key && !map.has(key)) {
            map.set(key, parsed);
          }
        } catch {
          // ignore malformed log details
        }
      }
      return map;
    },
  });

  const { data: templates = [] } = useQuery({
    queryKey: ["templates-min-list"],
    queryFn: async () => {
      const { data } = await supabase
        .from("message_templates")
        .select("id, name, type")
        .order("name");
      return (data ?? []) as Array<{ id: string; name: string; type?: string | null }>;
    },
  });

  const { data: defaultInactivityDays = 120 } = useQuery({
    queryKey: ["winback-default-days"],
    queryFn: async () => {
      const { data } = await supabase.from("app_settings").select("*").eq("id", 1).maybeSingle();
      const raw = (data ?? {}) as Record<string, unknown>;
      if (typeof raw.inactivity_days_threshold === "number") {
        return raw.inactivity_days_threshold;
      }
      const custom = Array.isArray(raw.custom_subgroups)
        ? (raw.custom_subgroups as Array<Record<string, unknown>>)
        : [];
      const meta = custom.find((i) => i?.__meta === "winback_config");
      if (typeof meta?.inactivity_days_threshold === "number") {
        return meta.inactivity_days_threshold;
      }
      return 120;
    },
  });

  const createMutation = useMutation({
    mutationFn: async (data: {
      name: string;
      period: string;
      templateId: string;
      runTime: string;
      audienceCardCodes?: string[];
      maxDispatchesPerRun?: number | null;
      previewConfirmed?: boolean;
    }) => {
      return createSchFn({ data });
    },
    onSuccess: () => {
      toast.success("Agendamento WhatsApp criado com sucesso!");
      setModalOpen(false);
      qc.invalidateQueries({ queryKey: ["schedules-list"] });
    },
    onError: (err: unknown) => {
      const msg = err instanceof Error ? err.message : "Erro ao criar agendamento.";
      toast.error(msg);
    },
  });

  const toggleMutation = useMutation({
    mutationFn: async ({
      id,
      enabled,
      previewConfirmed,
    }: {
      id: string;
      enabled: boolean;
      previewConfirmed?: boolean;
    }) => {
      return toggleSchFn({ data: { id, enabled, previewConfirmed } });
    },
    onSuccess: () => {
      setActivatingSchedule(null);
      setActivationPreview(null);
      qc.invalidateQueries({ queryKey: ["schedules-list"] });
    },
    onError: (err: unknown) => {
      const msg = err instanceof Error ? err.message : "Erro ao alterar status do agendamento.";
      toast.error(msg);
    },
  });

  const updateTimeMutation = useMutation({
    mutationFn: async ({
      id,
      runTime,
      maxDispatchesPerRun,
    }: {
      id: string;
      runTime: string;
      maxDispatchesPerRun?: number | null;
    }) => {
      return updateTimeFn({ data: { id, runTime, maxDispatchesPerRun } });
    },
    onSuccess: () => {
      toast.success("Configuração da agenda atualizada com sucesso.");
      qc.invalidateQueries({ queryKey: ["schedules-list"] });
    },
    onError: (err: unknown) => {
      const msg = err instanceof Error ? err.message : "Erro ao atualizar agendamento.";
      toast.error(msg);
    },
  });

  const deleteMutation = useMutation({
    mutationFn: async (id: string) => {
      return deleteSchFn({ data: { id } });
    },
    onSuccess: () => {
      toast.success("Agendamento removido.");
      qc.invalidateQueries({ queryKey: ["schedules-list"] });
    },
    onError: (err: unknown) => {
      const msg = err instanceof Error ? err.message : "Erro ao remover agendamento.";
      toast.error(msg);
    },
  });

  const handleToggleSchedule = async (sch: ScheduleItem, checked: boolean) => {
    if (checked && sch.period === "rel:one_off") {
      const codes = sch.audience_card_codes ?? [];
      if (codes.length === 0) {
        toast.error("Esta campanha pontual não possui CardCodes configurados.");
        return;
      }
      setActivatingSchedule(sch);
      setActivationPreview(null);
      setIsPreviewLoading(true);
      try {
        const res = await previewCampaignFn({ data: { audienceCardCodes: codes } });
        setActivationPreview(res);
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : "Falha ao consultar prévia no SAP.";
        toast.error(msg);
        setActivatingSchedule(null);
      } finally {
        setIsPreviewLoading(false);
      }
      return;
    }

    toggleMutation.mutate({ id: sch.id, enabled: checked });
  };

  const handleDelete = (id: string, name: string) => {
    if (confirm(`Deseja realmente remover o agendamento "${name}"?`)) {
      deleteMutation.mutate(id);
    }
  };

  const npsSchedules = schedules.filter((sch) => !isRelationshipScheduleItem(sch));
  const relationshipSchedules = schedules.filter(isRelationshipScheduleItem);
  const filteredSchedules =
    filterTab === "nps"
      ? npsSchedules
      : filterTab === "relacionamento"
        ? relationshipSchedules
        : schedules;

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Agendamentos Automáticos WhatsApp</h1>
          <p className="text-sm text-muted-foreground">
            Gerencie NPS pós-venda, reativação, aniversários e campanhas WhatsApp usando dados do
            SAP.
          </p>
        </div>
        <Button onClick={() => setModalOpen(true)} className="h-9 gap-1.5 font-medium shadow-sm">
          <Plus className="size-4" />
          Novo Agendamento WhatsApp
        </Button>
      </div>

      <Tabs value={filterTab} onValueChange={(value) => setFilterTab(value as typeof filterTab)}>
        <TabsList>
          <TabsTrigger value="all">Todos ({schedules.length})</TabsTrigger>
          <TabsTrigger value="nps">NPS ({npsSchedules.length})</TabsTrigger>
          <TabsTrigger value="relacionamento">
            Relacionamento ({relationshipSchedules.length})
          </TabsTrigger>
        </TabsList>
      </Tabs>

      {isLoading ? (
        <div className="flex flex-col items-center justify-center min-h-[300px] gap-3">
          <Loader2 className="size-8 animate-spin text-primary" />
          <p className="text-sm text-muted-foreground">Carregando rotinas agendadas...</p>
        </div>
      ) : filteredSchedules.length === 0 ? (
        <Card className="border-dashed border-border/80">
          <CardContent className="flex flex-col items-center justify-center py-12 text-center space-y-3">
            <div className="p-3 rounded-full bg-primary/10">
              <CalendarClock className="size-6 text-primary" />
            </div>
            <div>
              <h3 className="font-semibold text-base">Nenhum agendamento nesta categoria</h3>
              <p className="text-sm text-muted-foreground">
                Crie um agendamento para automatizar disparos de NPS ou Relacionamento via WhatsApp.
              </p>
            </div>
            <Button onClick={() => setModalOpen(true)} size="sm" className="gap-1">
              <Plus className="size-4" /> Criar Agendamento WhatsApp
            </Button>
          </CardContent>
        </Card>
      ) : (
        <div className="grid gap-4 grid-cols-1 md:grid-cols-2 xl:grid-cols-3">
          {filteredSchedules.map((sch) => {
            const badgeInfo = getScheduleTypeBadge(sch);
            const summary: ScheduleExecutionSummary | null =
              (sch.last_execution_summary as ScheduleExecutionSummary | null) ||
              executionLogsBySchedule.get(sch.id) ||
              executionLogsBySchedule.get(sch.name) ||
              null;

            const totalExcluded = summary?.excluded
              ? (summary.excluded.noConsent || 0) +
                (summary.excluded.invalidPhone || 0) +
                (summary.excluded.blockedSubgroup || 0) +
                (summary.excluded.notFoundInSap || 0)
              : 0;

            return (
              <Card
                key={sch.id}
                className="shadow-sm border-border/60 hover:shadow-md transition-shadow flex flex-col justify-between"
              >
                <CardHeader className="pb-3">
                  <div className="flex items-start justify-between gap-2">
                    <div className="space-y-1">
                      <CardTitle className="text-base font-semibold">{sch.name}</CardTitle>
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <Badge
                          variant={sch.enabled ? "default" : "secondary"}
                          className="text-[10px]"
                        >
                          {sch.enabled ? "Ativo" : "Pausado"}
                        </Badge>
                        <Badge variant="outline" className="text-[10px] font-medium">
                          {badgeInfo.label}
                        </Badge>
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      <Switch
                        checked={sch.enabled}
                        onCheckedChange={(checked) => handleToggleSchedule(sch, checked)}
                      />
                      <Button
                        variant="ghost"
                        size="icon"
                        className="size-8 text-destructive hover:text-destructive"
                        onClick={() => handleDelete(sch.id, sch.name)}
                      >
                        <Trash2 className="size-3.5" />
                      </Button>
                    </div>
                  </div>
                </CardHeader>
                <CardContent className="space-y-3 pt-0">
                  <div className="space-y-2 text-xs text-muted-foreground bg-muted/30 p-3 rounded-md border border-border/40">
                    <div className="flex justify-between items-center gap-2">
                      <span>Modelo WhatsApp:</span>
                      <span className="font-semibold text-foreground truncate">
                        {sch.message_templates?.name || "—"}
                      </span>
                    </div>
                    <div className="flex justify-between items-center">
                      <span>Horário diário:</span>
                      <Input
                        type="time"
                        defaultValue={sch.run_time || "09:00"}
                        onBlur={(e) => {
                          if (e.target.value !== sch.run_time) {
                            updateTimeMutation.mutate({ id: sch.id, runTime: e.target.value });
                          }
                        }}
                        className="w-[100px] h-7 text-xs font-mono"
                      />
                    </div>
                    <div className="flex justify-between items-center">
                      <span>Limite por execução:</span>
                      <Input
                        type="number"
                        min={1}
                        max={5000}
                        placeholder="Padrão global"
                        defaultValue={sch.max_dispatches_per_run ?? ""}
                        onBlur={(e) => {
                          const raw = e.target.value.trim();
                          const parsed = raw ? Math.max(1, parseInt(raw, 10) || 1) : null;
                          if (parsed !== (sch.max_dispatches_per_run ?? null)) {
                            updateTimeMutation.mutate({
                              id: sch.id,
                              runTime: sch.run_time || "09:00",
                              maxDispatchesPerRun: parsed,
                            });
                          }
                        }}
                        className="w-[115px] h-7 text-xs font-mono"
                      />
                    </div>
                    <div className="flex justify-between items-center pt-1 border-t border-border/40 text-[11px]">
                      <span>Último disparo:</span>
                      <span className="font-mono">{formatLocalizedDateTime(sch.last_run_at)}</span>
                    </div>
                  </div>

                  {/* Item 7: Resumo da última execução com motivos de exclusão */}
                  {summary && (
                    <div className="rounded-md border border-border/60 bg-background/80 p-2.5 space-y-2 text-[11px]">
                      <div className="flex items-center justify-between font-semibold text-foreground">
                        <span>Resumo da Última Execução</span>
                        <span className="text-[10px] font-mono text-muted-foreground">
                          {formatLocalizedDateTime(summary.executedAt)}
                        </span>
                      </div>

                      {summary.error ? (
                        <div className="p-2 rounded bg-rose-500/10 border border-rose-500/20 text-rose-600 dark:text-rose-400">
                          {summary.error}
                        </div>
                      ) : (
                        <>
                          <div className="grid grid-cols-3 gap-1.5 text-center">
                            <div className="p-1.5 rounded bg-muted/40 border border-border/40">
                              <span className="block text-[10px] text-muted-foreground">
                                Elegíveis
                              </span>
                              <strong className="text-xs text-foreground">
                                {summary.eligible}
                              </strong>
                            </div>
                            <div className="p-1.5 rounded bg-emerald-500/10 border border-emerald-500/20 text-emerald-700 dark:text-emerald-400">
                              <span className="block text-[10px]">Enviados</span>
                              <strong className="text-xs">{summary.sent}</strong>
                            </div>
                            <div className="p-1.5 rounded bg-rose-500/10 border border-rose-500/20 text-rose-700 dark:text-rose-400">
                              <span className="block text-[10px]">Falhas</span>
                              <strong className="text-xs">{summary.failed}</strong>
                            </div>
                          </div>

                          <div className="flex flex-wrap items-center justify-between gap-1 text-[10px] text-muted-foreground pt-0.5">
                            <span>
                              Já enviados (dedup): <strong>{summary.alreadySent}</strong>
                            </span>
                            <span>
                              Restantes p/ próxima: <strong>{summary.remainingByLimit}</strong>
                            </span>
                          </div>

                          <div className="pt-1.5 border-t border-border/40 space-y-1">
                            <div className="font-medium text-muted-foreground flex items-center justify-between">
                              <span>Excluídos por motivo:</span>
                              <strong>{totalExcluded}</strong>
                            </div>
                            <div className="grid grid-cols-2 gap-x-2 gap-y-0.5 text-[10px] text-muted-foreground">
                              <span>
                                • Sem consentimento:{" "}
                                <strong className="text-foreground">
                                  {summary.excluded?.noConsent ?? 0}
                                </strong>
                              </span>
                              <span>
                                • Telefone inválido:{" "}
                                <strong className="text-foreground">
                                  {summary.excluded?.invalidPhone ?? 0}
                                </strong>
                              </span>
                              <span>
                                • Subgrupo bloqueado:{" "}
                                <strong className="text-foreground">
                                  {summary.excluded?.blockedSubgroup ?? 0}
                                </strong>
                              </span>
                              <span>
                                • Não achado no SAP:{" "}
                                <strong className="text-foreground">
                                  {summary.excluded?.notFoundInSap ?? 0}
                                </strong>
                              </span>
                            </div>
                          </div>

                          {summary.phoneSourceNote && (
                            <div className="text-[10px] text-muted-foreground italic pt-1 border-t border-border/30">
                              {summary.phoneSourceNote}
                            </div>
                          )}
                        </>
                      )}
                    </div>
                  )}
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}

      <ScheduleModal
        open={modalOpen}
        onOpenChange={setModalOpen}
        templates={templates}
        defaultInactivityDays={defaultInactivityDays}
        onSave={async (data) => {
          await createMutation.mutateAsync(data);
        }}
        isSaving={createMutation.isPending}
      />

      {/* Item 8: Preview & Confirmation Dialog before activating an existing one-off campaign */}
      <Dialog
        open={Boolean(activatingSchedule)}
        onOpenChange={(open) => {
          if (!open) {
            setActivatingSchedule(null);
            setActivationPreview(null);
          }
        }}
      >
        <DialogContent className="w-[95vw] sm:max-w-lg">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-base">
              <Eye className="size-4 text-primary" /> Prévia de Destinatários no SAP —{" "}
              {activatingSchedule?.name}
            </DialogTitle>
          </DialogHeader>

          {isPreviewLoading ? (
            <div className="flex flex-col items-center justify-center py-8 gap-2">
              <Loader2 className="size-6 animate-spin text-primary" />
              <p className="text-xs text-muted-foreground">
                Consultando CardCodes da campanha no SAP Service Layer...
              </p>
            </div>
          ) : activationPreview ? (
            <div className="space-y-3 text-xs">
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                <div className="p-2 rounded bg-muted/40 border">
                  <span className="text-muted-foreground block">Informados:</span>
                  <strong className="text-sm">{activationPreview.uniqueInformedCount}</strong>
                </div>
                <div className="p-2 rounded bg-muted/40 border">
                  <span className="text-muted-foreground block">Encontrados:</span>
                  <strong className="text-sm">{activationPreview.foundCount}</strong>
                </div>
                <div className="p-2 rounded bg-emerald-500/10 border border-emerald-500/30 text-emerald-700 dark:text-emerald-400">
                  <span className="block">Destinatários finais:</span>
                  <strong className="text-sm">{activationPreview.finalRecipientsCount}</strong>
                </div>
                <div className="p-2 rounded bg-rose-500/10 border border-rose-500/30 text-rose-700 dark:text-rose-400">
                  <span className="block">Não encontrados:</span>
                  <strong className="text-sm">{activationPreview.notFoundCodes.length}</strong>
                </div>
                <div className="p-2 rounded bg-amber-500/10 border border-amber-500/30 text-amber-700 dark:text-amber-400">
                  <span className="block">Sem consentimento:</span>
                  <strong className="text-sm">{activationPreview.noConsentCount}</strong>
                </div>
                <div className="p-2 rounded bg-amber-500/10 border border-amber-500/30 text-amber-700 dark:text-amber-400">
                  <span className="block">Sem celular / Subgrupo:</span>
                  <strong className="text-sm">
                    {activationPreview.invalidPhoneCount} /{" "}
                    {activationPreview.blockedSubgroupCount}
                  </strong>
                </div>
              </div>

              {activationPreview.notFoundCodes.length > 0 && (
                <div className="p-2.5 rounded bg-rose-500/5 border border-rose-500/20">
                  <span className="font-semibold text-rose-600 dark:text-rose-400">
                    CardCodes não encontrados no SAP:
                  </span>{" "}
                  <span className="font-mono break-all">
                    {activationPreview.notFoundCodes.join(", ")}
                  </span>
                </div>
              )}
            </div>
          ) : null}

          <DialogFooter className="gap-2">
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                setActivatingSchedule(null);
                setActivationPreview(null);
              }}
            >
              Cancelar
            </Button>
            <Button
              type="button"
              disabled={!activationPreview || toggleMutation.isPending}
              onClick={() => {
                if (activatingSchedule) {
                  toggleMutation.mutate({
                    id: activatingSchedule.id,
                    enabled: true,
                    previewConfirmed: true,
                  });
                }
              }}
            >
              <CheckCircle2 className="mr-1.5 size-4" />
              Confirmar e Ativar Campanha
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
