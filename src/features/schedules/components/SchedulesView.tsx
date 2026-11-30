import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { supabase } from "@/integrations/supabase/client";
import {
  createSchedule,
  toggleSchedule,
  updateScheduleTime,
  deleteSchedule,
} from "../schedules.functions";
import { ScheduleModal } from "./ScheduleModal";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Switch } from "@/components/ui/switch";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { toast } from "sonner";
import { Plus, Trash2, CalendarClock, Loader2 } from "lucide-react";
import { formatLocalizedDateTime } from "@/core/utils/date.utils";
import type { ScheduleItem } from "../types";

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

  const createSchFn = useServerFn(createSchedule);
  const toggleSchFn = useServerFn(toggleSchedule);
  const updateTimeFn = useServerFn(updateScheduleTime);
  const deleteSchFn = useServerFn(deleteSchedule);

  const { data: schedules = [], isLoading } = useQuery({
    queryKey: ["schedules-list"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("schedules")
        .select("*, message_templates(id, name)")
        .order("created_at", { ascending: false });
      if (error) throw new Error(error.message);
      return (data ?? []) as ScheduleItem[];
    },
  });

  const { data: templates = [] } = useQuery({
    queryKey: ["templates-min-list"],
    queryFn: async () => {
      const { data } = await supabase.from("message_templates").select("id, name, type").order("name");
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
    mutationFn: async ({ id, enabled }: { id: string; enabled: boolean }) => {
      return toggleSchFn({ data: { id, enabled } });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["schedules-list"] });
    },
  });

  const updateTimeMutation = useMutation({
    mutationFn: async ({ id, runTime }: { id: string; runTime: string }) => {
      return updateTimeFn({ data: { id, runTime } });
    },
    onSuccess: () => {
      toast.success("Horário atualizado com sucesso.");
      qc.invalidateQueries({ queryKey: ["schedules-list"] });
    },
    onError: (err: unknown) => {
      const msg = err instanceof Error ? err.message : "Erro ao atualizar horário.";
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
            Gerencie NPS pós-venda, reativação, aniversários e campanhas WhatsApp usando dados do SAP.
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
        <div className="grid gap-4 grid-cols-1 md:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
          {filteredSchedules.map((sch) => {
            const badgeInfo = getScheduleTypeBadge(sch);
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
                        onCheckedChange={(checked) =>
                          toggleMutation.mutate({ id: sch.id, enabled: checked })
                        }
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
                    <div className="flex justify-between items-center pt-1 border-t border-border/40 text-[11px]">
                      <span>Último disparo:</span>
                      <span className="font-mono">{formatLocalizedDateTime(sch.last_run_at)}</span>
                    </div>
                  </div>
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
    </div>
  );
}
