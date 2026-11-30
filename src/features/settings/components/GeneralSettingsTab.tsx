import { useState } from "react";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Badge } from "@/components/ui/badge";
import { ShieldAlert, Plus, Trash2, RotateCcw, PauseCircle, SlidersHorizontal } from "lucide-react";
import type { AppSettingsData } from "../types";
import type { SapSubgroup } from "@/integrations/sap/sap.types";

interface GeneralSettingsTabProps {
  form: AppSettingsData;
  subgroups: SapSubgroup[];
  onChange: (updated: Partial<AppSettingsData>) => void;
}

export function GeneralSettingsTab({ form, subgroups, onChange }: GeneralSettingsTabProps) {
  const [selectedSubgroupToAdd, setSelectedSubgroupToAdd] = useState("");

  const allSubgroups = [...subgroups, ...(form.custom_subgroups || [])];

  const handleAddBlocked = () => {
    if (!selectedSubgroupToAdd) return;
    if (form.blocked_subgroups.includes(selectedSubgroupToAdd)) return;

    onChange({
      blocked_subgroups: [...form.blocked_subgroups, selectedSubgroupToAdd],
    });
    setSelectedSubgroupToAdd("");
  };

  const handleRemoveBlocked = (codeToRemove: string) => {
    onChange({
      blocked_subgroups: form.blocked_subgroups.filter((c) => c !== codeToRemove),
    });
  };

  return (
    <div className="space-y-6">
      {/* Item 6: Controle Global de Envios Automáticos (Pausa Geral e Limite por Execução) */}
      <Card
        className={`shadow-sm ${
          form.auto_dispatch_paused ? "border-amber-500/50 bg-amber-500/5" : "border-border/60"
        }`}
      >
        <CardHeader className="pb-3">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
            <div className="space-y-1">
              <div className="flex items-center gap-2">
                <PauseCircle
                  className={`size-5 ${
                    form.auto_dispatch_paused ? "text-amber-500" : "text-primary"
                  }`}
                />
                <CardTitle className="text-base font-semibold">
                  Controle Global dos Envios Automáticos (Cron)
                </CardTitle>
                <Badge variant={form.auto_dispatch_paused ? "destructive" : "default"}>
                  {form.auto_dispatch_paused ? "Envios Pausados" : "Operação Normal"}
                </Badge>
              </div>
              <CardDescription>
                Pause temporariamente todas as rotinas automáticas do agendador ou defina o teto
                padrão de mensagens enviadas por execução.
              </CardDescription>
            </div>
            <div className="flex items-center gap-2">
              <Label htmlFor="auto-dispatch-paused" className="text-xs font-medium cursor-pointer">
                Pausar todos os envios automáticos
              </Label>
              <Switch
                id="auto-dispatch-paused"
                checked={Boolean(form.auto_dispatch_paused)}
                onCheckedChange={(checked) => onChange({ auto_dispatch_paused: checked })}
              />
            </div>
          </div>
        </CardHeader>
        <CardContent className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-2">
            <Label htmlFor="max-dispatches-per-run">
              Limite Padrão de Envios por Execução (Por Agenda)
            </Label>
            <Input
              id="max-dispatches-per-run"
              type="number"
              min={1}
              max={5000}
              value={form.max_dispatches_per_run ?? 100}
              onChange={(e) =>
                onChange({
                  max_dispatches_per_run: Math.min(
                    5000,
                    Math.max(1, parseInt(e.target.value, 10) || 100),
                  ),
                })
              }
            />
            <p className="text-xs text-muted-foreground">
              Teto máximo de mensagens disparadas por rodada de cada agenda (pode ser sobrescrito
              individualmente em cada agendamento). O excedente fica para a próxima execução.
            </p>
          </div>

          <div className="space-y-2">
            <Label htmlFor="pending-stale-minutes">
              Alerta de Registros Presos em Pendente (Minutos)
            </Label>
            <Input
              id="pending-stale-minutes"
              type="number"
              min={5}
              max={1440}
              value={form.pending_stale_minutes ?? 30}
              onChange={(e) =>
                onChange({
                  pending_stale_minutes: Math.min(
                    1440,
                    Math.max(5, parseInt(e.target.value, 10) || 30),
                  ),
                })
              }
            />
            <p className="text-xs text-muted-foreground">
              Registros em status <code>pending</code> há mais tempo que este limite aparecem na
              lista de conciliação manual em <strong>Pesquisas Realizadas</strong>.
            </p>
          </div>
        </CardContent>
      </Card>

      {/* Subgrupos SAP Bloqueados */}
      <Card className="shadow-sm border-border/60">
        <CardHeader className="pb-3">
          <div className="flex items-center gap-2">
            <ShieldAlert className="size-5 text-rose-500" />
            <CardTitle className="text-base font-semibold">Subgrupos SAP Bloqueados</CardTitle>
          </div>
          <CardDescription>
            Clientes pertencentes aos subgrupos bloqueados abaixo serão ignorados nas rotinas
            automáticas de pesquisa.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {/* Add Subgroup Bar */}
          <div className="flex flex-col sm:flex-row items-end gap-3 p-3 bg-muted/40 rounded-lg border border-border/50">
            <div className="space-y-1 flex-1 min-w-[240px]">
              <Label className="text-xs text-muted-foreground">
                Selecionar Subgrupo do Catálogo SAP
              </Label>
              <Select value={selectedSubgroupToAdd} onValueChange={setSelectedSubgroupToAdd}>
                <SelectTrigger className="h-9 bg-background">
                  <SelectValue placeholder="Selecione um subgrupo para bloquear..." />
                </SelectTrigger>
                <SelectContent className="max-h-72">
                  {allSubgroups
                    .filter((sg) => !form.blocked_subgroups.includes(sg.Code))
                    .map((sg, idx) => (
                      <SelectItem key={`${sg.Code}-${idx}`} value={sg.Code}>
                        <span className="font-medium">{sg.Name || "(Sem Subgrupo)"}</span>{" "}
                        <span className="text-xs text-muted-foreground">
                          ({sg.Group || sg.groupName})
                        </span>
                      </SelectItem>
                    ))}
                </SelectContent>
              </Select>
            </div>
            <Button
              type="button"
              onClick={handleAddBlocked}
              disabled={!selectedSubgroupToAdd}
              className="h-9 gap-1"
            >
              <Plus className="size-4" /> Bloquear Subgrupo
            </Button>
          </div>

          {/* Blocked List */}
          <div className="space-y-2">
            <Label className="text-sm font-semibold">
              Subgrupos Atualmente Bloqueados ({form.blocked_subgroups.length})
            </Label>
            {form.blocked_subgroups.length === 0 ? (
              <div className="p-6 text-center text-sm text-muted-foreground border border-dashed rounded-lg">
                Nenhum subgrupo bloqueado. Todos os clientes faturados poderão receber pesquisas.
              </div>
            ) : (
              <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                {form.blocked_subgroups.map((code) => {
                  const matched = allSubgroups.find((s) => s.Code === code);
                  return (
                    <div
                      key={code}
                      className="flex items-center justify-between p-2.5 rounded-md border border-rose-500/20 bg-rose-500/5 text-xs"
                    >
                      <div className="truncate pr-2">
                        <div className="font-semibold text-rose-700 dark:text-rose-400 truncate">
                          {matched?.Name || code}
                        </div>
                        <div className="text-[10px] text-muted-foreground truncate">
                          {matched?.Group || matched?.groupName || "Grupo SAP"}
                        </div>
                      </div>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="size-7 text-rose-500 hover:text-rose-700 hover:bg-rose-500/10 shrink-0"
                        onClick={() => handleRemoveBlocked(code)}
                      >
                        <Trash2 className="size-3.5" />
                      </Button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </CardContent>
      </Card>

      {/* Reativação de Clientes Inativos (Relacionamento / Winback) */}
      <Card className="shadow-sm border-primary/25">
        <CardHeader className="pb-3">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
            <div className="space-y-1">
              <div className="flex items-center gap-2">
                <RotateCcw className="size-5 text-primary" />
                <CardTitle className="text-base font-semibold">
                  Reativação de Clientes Inativos (Relacionamento WhatsApp)
                </CardTitle>
                <Badge variant={form.winback_enabled ? "default" : "secondary"}>
                  {form.winback_enabled ? "Ativa" : "Pausada"}
                </Badge>
              </div>
              <CardDescription>
                Configure os parâmetros padrão utilizados para identificar clientes inativos no SAP
                Business One e controlar os disparos de reativação via WhatsApp.
              </CardDescription>
            </div>
            <div className="flex items-center gap-2">
              <Label htmlFor="winback-enabled" className="text-xs font-medium cursor-pointer">
                Habilitar Reativação
              </Label>
              <Switch
                id="winback-enabled"
                checked={form.winback_enabled}
                onCheckedChange={(checked) => onChange({ winback_enabled: checked })}
              />
            </div>
          </div>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-3">
            <div className="space-y-2">
              <Label htmlFor="inactivity-days">Tempo de Inatividade sem Compra (Dias)</Label>
              <Input
                id="inactivity-days"
                type="number"
                min={15}
                max={730}
                disabled={!form.winback_enabled}
                value={form.inactivity_days_threshold}
                onChange={(e) =>
                  onChange({
                    inactivity_days_threshold: Math.min(
                      730,
                      Math.max(15, parseInt(e.target.value, 10) || 120),
                    ),
                  })
                }
              />
              <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                {[60, 90, 120, 180, 365].map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    disabled={!form.winback_enabled}
                    onClick={() => onChange({ inactivity_days_threshold: preset })}
                    className={`px-2 py-0.5 text-[11px] rounded border transition-colors ${
                      form.inactivity_days_threshold === preset
                        ? "bg-primary text-primary-foreground border-primary font-semibold"
                        : "bg-muted/50 text-muted-foreground border-border hover:text-foreground"
                    }`}
                  >
                    {preset}d
                  </button>
                ))}
              </div>
              <p className="text-xs text-muted-foreground">
                Clientes sem notas faturadas no SAP há mais de{" "}
                <strong>{form.inactivity_days_threshold} dias</strong> entram na regra de
                reativação.
              </p>
            </div>

            <div className="space-y-2">
              <Label htmlFor="winback-cooldown">Intervalo entre Contatos de Reativação (Dias)</Label>
              <Input
                id="winback-cooldown"
                type="number"
                min={1}
                max={365}
                disabled={!form.winback_enabled}
                value={form.winback_cooldown_days}
                onChange={(e) =>
                  onChange({
                    winback_cooldown_days: Math.min(
                      365,
                      Math.max(1, parseInt(e.target.value, 10) || 30),
                    ),
                  })
                }
              />
              <p className="text-xs text-muted-foreground">
                Tempo mínimo de carência antes de enviar uma nova mensagem de reativação para o
                mesmo cliente via WhatsApp.
              </p>
            </div>

            <div className="space-y-2">
              <Label htmlFor="winback-min-orders">Mínimo de Compras Anteriores no SAP</Label>
              <Input
                id="winback-min-orders"
                type="number"
                min={1}
                max={100}
                disabled={!form.winback_enabled}
                value={form.winback_min_historical_orders}
                onChange={(e) =>
                  onChange({
                    winback_min_historical_orders: Math.min(
                      100,
                      Math.max(1, parseInt(e.target.value, 10) || 1),
                    ),
                  })
                }
              />
              <p className="text-xs text-muted-foreground">
                Quantidade mínima de pedidos faturados no histórico do cliente para ser elegível à
                campanha de reativação.
              </p>
            </div>
          </div>
        </CardContent>
      </Card>

      <Card className="shadow-sm border-border/60">
        <CardHeader className="pb-3">
          <CardTitle className="text-base font-semibold">
            Campo SAP para Aniversário da Empresa
          </CardTitle>
          <CardDescription>
            Informe o nome técnico do campo personalizado do Parceiro de Negócios que guarda a data
            de fundação. Deixe vazio até confirmar o nome no SAP Service Layer.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-2">
          <Label htmlFor="company-anniversary-field">Campo técnico SAP</Label>
          <Input
            id="company-anniversary-field"
            value={form.company_anniversary_field}
            onChange={(event) =>
              onChange({ company_anniversary_field: event.target.value.trim() })
            }
            placeholder="U_U_DataFundacao"
            autoComplete="off"
          />
          <p className="text-xs text-muted-foreground">
            Use o nome como aparece na resposta da API do SAP. Sem essa configuração, a rotina de
            aniversário da empresa ficará em espera com erro visível no log.
          </p>
        </CardContent>
      </Card>

      {/* Retry and Category Validity Windows (Item 4) */}
      <Card className="shadow-sm border-border/60">
        <CardHeader className="pb-3">
          <div className="flex items-center gap-2">
            <SlidersHorizontal className="size-4 text-primary" />
            <CardTitle className="text-base font-semibold">
              Regras de Reenvio & Janelas de Validade por Categoria
            </CardTitle>
          </div>
          <CardDescription>
            Configure intervalos de retentativa e o prazo máximo de validade de reenvio para cada
            tipo de disparo.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-5">
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-2">
              <Label htmlFor="retry-interval">Intervalo entre Tentativas (Horas)</Label>
              <Input
                id="retry-interval"
                type="number"
                min={1}
                max={168}
                value={form.retry_interval_hours}
                onChange={(e) =>
                  onChange({ retry_interval_hours: parseInt(e.target.value, 10) || 24 })
                }
              />
              <p className="text-xs text-muted-foreground">
                Tempo mínimo de espera antes de tentar reenviar um disparo com erro.
              </p>
            </div>

            <div className="space-y-2">
              <Label htmlFor="max-attempts">Máximo de Tentativas</Label>
              <Input
                id="max-attempts"
                type="number"
                min={1}
                max={10}
                value={form.max_retry_attempts}
                onChange={(e) =>
                  onChange({ max_retry_attempts: parseInt(e.target.value, 10) || 3 })
                }
              />
              <p className="text-xs text-muted-foreground">
                Limite máximo de tentativas antes de encerrar o envio como falha definitiva.
              </p>
            </div>
          </div>

          <div className="grid gap-4 sm:grid-cols-3 pt-3 border-t border-border/40">
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <Label htmlFor="retry-bday-sameday" className="text-xs font-semibold">
                  Aniversários: Só no Mesmo Dia
                </Label>
                <Switch
                  id="retry-bday-sameday"
                  checked={form.retry_window_birthday_same_day ?? true}
                  onCheckedChange={(checked) =>
                    onChange({ retry_window_birthday_same_day: checked })
                  }
                />
              </div>
              <p className="text-xs text-muted-foreground">
                Encerra falhas de aniversário quando o dia vira, evitando reenviar parabéns no dia
                seguinte.
              </p>
            </div>

            <div className="space-y-2">
              <Label htmlFor="retry-winback-hours" className="text-xs font-semibold">
                Validade de Reenvio — Reativação (Horas)
              </Label>
              <Input
                id="retry-winback-hours"
                type="number"
                min={1}
                max={336}
                value={form.retry_window_winback_hours ?? 48}
                onChange={(e) =>
                  onChange({
                    retry_window_winback_hours: Math.min(
                      336,
                      Math.max(1, parseInt(e.target.value, 10) || 48),
                    ),
                  })
                }
              />
              <p className="text-xs text-muted-foreground">
                Prazo máximo (padrão 48h) para retentar mensagens de reativação com falha.
              </p>
            </div>

            <div className="space-y-2">
              <Label htmlFor="retry-campaign-hours" className="text-xs font-semibold">
                Validade de Reenvio — Campanhas (Horas)
              </Label>
              <Input
                id="retry-campaign-hours"
                type="number"
                min={1}
                max={336}
                value={form.retry_window_campaigns_hours ?? 48}
                onChange={(e) =>
                  onChange({
                    retry_window_campaigns_hours: Math.min(
                      336,
                      Math.max(1, parseInt(e.target.value, 10) || 48),
                    ),
                  })
                }
              />
              <p className="text-xs text-muted-foreground">
                Prazo máximo (padrão 48h) para retentar mensagens de campanha pontual com falha.
              </p>
            </div>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
