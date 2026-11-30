import { useState, useMemo } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Loader2, Calendar, ShieldCheck, AlertCircle, RotateCcw } from "lucide-react";
import { toast } from "sonner";
import { isCommercialHour } from "@/core/utils/date.utils";
import { getNormalizedCategory, isTemplateActive } from "@/features/templates/types";

export type DispatchCategory =
  | "nps"
  | "winback"
  | "customer_birthday"
  | "company_anniversary"
  | "one_off";

interface ScheduleModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  templates: Array<{ id: string; name: string; type?: string | null }>;
  defaultInactivityDays?: number;
  onSave: (data: {
    name: string;
    period: string;
    templateId: string;
    runTime: string;
    audienceCardCodes?: string[];
  }) => Promise<void>;
  isSaving: boolean;
}

const DISPATCH_CATEGORIES: Array<{ value: DispatchCategory; label: string }> = [
  { value: "nps", label: "📊 Pesquisa de Satisfação (NPS — Notas Fiscais SAP)" },
  { value: "winback", label: "🔄 Reativação de clientes inativos" },
  { value: "customer_birthday", label: "🎂 Aniversário do contato do cliente" },
  { value: "company_anniversary", label: "🎉 Aniversário da empresa cliente" },
  { value: "one_off", label: "💬 Campanha pontual de WhatsApp" },
];

const PERIOD_TYPES = [
  { value: "yesterday", label: "Vendas do Dia Anterior (Ontem)" },
  { value: "day", label: "Vendas do Dia Atual" },
  { value: "week", label: "Vendas da Semana Vigente" },
  { value: "month", label: "Vendas do Mês Atual" },
];

const WEEKDAYS = [
  { value: "1", label: "Segunda-feira" },
  { value: "2", label: "Terça-feira" },
  { value: "3", label: "Quarta-feira" },
  { value: "4", label: "Quinta-feira" },
  { value: "5", label: "Sexta-feira" },
];

export function ScheduleModal({
  open,
  onOpenChange,
  templates,
  defaultInactivityDays = 120,
  onSave,
  isSaving,
}: ScheduleModalProps) {
  const [dispatchCategory, setDispatchCategory] = useState<DispatchCategory>("nps");
  const [name, setName] = useState("");
  const [periodType, setPeriodType] = useState("yesterday");
  const [weekday, setWeekday] = useState("5");
  const [monthDay, setMonthDay] = useState("20");
  const [inactivityDays, setInactivityDays] = useState(() => String(defaultInactivityDays));
  const [templateId, setTemplateId] = useState("");
  const [runTime, setRunTime] = useState("09:00");
  const [audienceCardCodesText, setAudienceCardCodesText] = useState("");

  const matchingTemplates = templates.filter((template) => {
    if (!isTemplateActive(template)) return false;
    const category = getNormalizedCategory(template.type, template.name);
    if (dispatchCategory === "nps") return category === "inicial";
    if (dispatchCategory === "winback") return category === "reativacao";
    if (dispatchCategory === "customer_birthday") return category === "aniversario_cliente";
    if (dispatchCategory === "company_anniversary") return category === "aniversario_empresa";
    return category === "pontual";
  });

  const isTimeValid = useMemo(() => isCommercialHour(runTime), [runTime]);

  const handleDispatchCategoryChange = (cat: DispatchCategory) => {
    setDispatchCategory(cat);
    if (cat === "winback") {
      const days = String(defaultInactivityDays || 120);
      setInactivityDays(days);
      setName(`[REATIVAÇÃO ${days}d] Clientes Inativos`);
    } else if (cat === "customer_birthday") {
      setName("[ANIVERSÁRIO CLIENTE] Felicitação Diária");
    } else if (cat === "company_anniversary") {
      setName("[ANIVERSÁRIO EMPRESA] Parabéns ao Parceiro");
    } else if (cat === "one_off") {
      setName("[PONTUAL] Campanha de Relacionamento");
    } else {
      setName("");
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!templateId) {
      return toast.warning("Selecione um modelo de mensagem WhatsApp.");
    }

    if (!isTimeValid) {
      return toast.error(
        "O horário deve ser estritamente em horário comercial (entre 08:00 e 18:00).",
      );
    }

    if (!matchingTemplates.some((template) => template.id === templateId)) {
      return toast.warning("Selecione um modelo ativo da mesma categoria do agendamento.");
    }

    const audienceCardCodes = [...new Set(
      audienceCardCodesText.split(/[\s,;]+/).map((value) => value.trim()).filter(Boolean),
    )];
    if (dispatchCategory === "one_off" && audienceCardCodes.length === 0) {
      return toast.warning("Informe ao menos um CardCode SAP para limitar a campanha pontual.");
    }
    if (audienceCardCodes.some((code) => !/^[A-Za-z0-9._-]{1,50}$/.test(code))) {
      return toast.error("A lista contém um CardCode SAP inválido.");
    }

    let encodedPeriod = periodType;
    let finalName = name.trim();

    if (dispatchCategory === "nps") {
      if (periodType === "week") {
        encodedPeriod = `week:${weekday}`;
      } else if (periodType === "month") {
        encodedPeriod = `month:${monthDay}`;
      }
    } else if (dispatchCategory === "winback") {
      const days = Math.min(730, Math.max(30, Number(inactivityDays) || 120));
      encodedPeriod = `rel:winback:${days}`;
      if (!finalName.toUpperCase().includes("[REATIVA")) {
        finalName = `[REATIVAÇÃO ${days}d] ${finalName}`;
      }
    } else if (dispatchCategory === "customer_birthday") {
      encodedPeriod = "rel:customer_birthday";
      if (!finalName.toUpperCase().includes("[ANIVERS")) {
        finalName = `[ANIVERSÁRIO CLIENTE] ${finalName}`;
      }
    } else if (dispatchCategory === "company_anniversary") {
      encodedPeriod = "rel:company_anniversary";
      if (!finalName.toUpperCase().includes("[ANIVERS")) {
        finalName = `[ANIVERSÁRIO EMPRESA] ${finalName}`;
      }
    } else if (dispatchCategory === "one_off") {
      encodedPeriod = "rel:one_off";
      if (!finalName.toUpperCase().includes("[PONTUAL]")) {
        finalName = `[PONTUAL] ${finalName}`;
      }
    }

    await onSave({
      name: finalName,
      period: encodedPeriod,
      templateId,
      runTime,
      audienceCardCodes: dispatchCategory === "one_off" ? audienceCardCodes : [],
    });
    setDispatchCategory("nps");
    setName("");
    setPeriodType("yesterday");
    setWeekday("5");
    setMonthDay("20");
    setInactivityDays("120");
    setRunTime("09:00");
    setAudienceCardCodesText("");
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="w-[95vw] sm:max-w-lg max-h-[90vh] flex flex-col p-0 overflow-hidden shadow-2xl">
        <form onSubmit={handleSubmit} className="flex flex-col h-full max-h-[90vh] overflow-hidden">
          <DialogHeader className="p-5 pb-3 border-b border-border/50 shrink-0">
            <DialogTitle className="text-lg font-semibold flex items-center gap-2">
              <Calendar className="size-5 text-primary" /> Novo Agendamento de Disparo (WhatsApp)
            </DialogTitle>
          </DialogHeader>

          <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
            <div className="space-y-1">
              <Label>Tipo de Disparo (Somente WhatsApp)</Label>
              <Select
                value={dispatchCategory}
                onValueChange={(v) => handleDispatchCategoryChange(v as DispatchCategory)}
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {DISPATCH_CATEGORIES.map((c) => (
                    <SelectItem key={c.value} value={c.value}>
                      {c.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-1">
              <Label htmlFor="sch-name">Nome do Agendamento</Label>
              <Input
                id="sch-name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Ex: Disparo Diário NPS ou Reativação 120 dias"
                required
              />
            </div>

            {dispatchCategory === "nps" && (
              <>
                <div className="space-y-1">
                  <Label>Período de Vendas SAP a Consultar</Label>
                  <Select value={periodType} onValueChange={setPeriodType}>
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {PERIOD_TYPES.map((p) => (
                        <SelectItem key={p.value} value={p.value}>
                          {p.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>

                {periodType === "week" && (
                  <div className="space-y-2 rounded-lg border border-primary/30 bg-primary/5 p-3.5">
                    <div className="space-y-1">
                      <Label className="text-xs font-semibold text-primary flex items-center gap-1.5">
                        <Calendar className="size-3.5" /> Dia da Semana para Envio
                      </Label>
                      <Select value={weekday} onValueChange={setWeekday}>
                        <SelectTrigger className="bg-background">
                          <SelectValue placeholder="Selecione o dia da semana" />
                        </SelectTrigger>
                        <SelectContent>
                          {WEEKDAYS.map((w) => (
                            <SelectItem key={w.value} value={w.value}>
                              Toda {w.label} (Dias Úteis)
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                  </div>
                )}

                {periodType === "month" && (
                  <div className="space-y-2 rounded-lg border border-primary/30 bg-primary/5 p-3.5">
                    <div className="space-y-1">
                      <Label className="text-xs font-semibold text-primary flex items-center gap-1.5">
                        <Calendar className="size-3.5" /> Dia do Mês para Envio
                      </Label>
                      <Select value={monthDay} onValueChange={setMonthDay}>
                        <SelectTrigger className="bg-background">
                          <SelectValue placeholder="Selecione o dia do mês" />
                        </SelectTrigger>
                        <SelectContent className="max-h-56">
                          {Array.from({ length: 31 }, (_, i) => String(i + 1)).map((d) => (
                            <SelectItem key={d} value={d}>
                              Todo dia {d} do mês
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                  </div>
                )}
              </>
            )}

            {dispatchCategory === "winback" && (
              <div className="space-y-2 rounded-lg border border-primary/30 bg-primary/5 p-3.5">
                <Label
                  htmlFor="inactive-days"
                  className="text-xs font-semibold text-primary flex items-center gap-1.5"
                >
                  <RotateCcw className="size-3.5" /> Considerar cliente inativo sem compra há (dias)
                </Label>
                <Input
                  id="inactive-days"
                  type="number"
                  min={15}
                  max={730}
                  value={inactivityDays}
                  onChange={(e) => setInactivityDays(e.target.value)}
                  className="bg-background"
                  required
                />
                <p className="text-[11px] text-muted-foreground">
                  Padrão carregado de <strong>Configurações &gt; Geral</strong> (
                  {defaultInactivityDays} dias). Você pode alterar o padrão global nas Configurações
                  a qualquer momento.
                </p>
              </div>
            )}

            {dispatchCategory === "one_off" && (
              <div className="space-y-2 rounded-lg border border-primary/30 bg-primary/5 p-3.5">
                <Label htmlFor="campaign-card-codes" className="text-xs font-semibold text-primary">
                  Clientes da campanha (CardCode SAP)
                </Label>
                <textarea
                  id="campaign-card-codes"
                  value={audienceCardCodesText}
                  onChange={(event) => setAudienceCardCodesText(event.target.value)}
                  placeholder="C00001, C00002, C00003"
                  className="min-h-24 w-full rounded-md border bg-background px-3 py-2 text-sm"
                  maxLength={10000}
                />
                <p className="text-[11px] text-muted-foreground">
                  Informe os códigos separados por espaço, vírgula ou quebra de linha. A campanha
                  não será enviada para toda a base automaticamente.
                </p>
              </div>
            )}

            <div className="space-y-1">
              <Label>Modelo de Mensagem WhatsApp</Label>
              <Select value={templateId} onValueChange={setTemplateId} required>
                <SelectTrigger>
                  <SelectValue placeholder="Selecione um modelo cadastrado" />
                </SelectTrigger>
                <SelectContent>
                  {matchingTemplates.map((t) => (
                    <SelectItem key={t.id} value={t.id}>
                      {t.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="sch-time" className="flex items-center justify-between">
                <span>Horário de Execução</span>
                <span className="text-[11px] font-normal text-muted-foreground">
                  (Horário Comercial: 08:00 às 18:00)
                </span>
              </Label>
              <Input
                id="sch-time"
                type="time"
                min="08:00"
                max="18:00"
                value={runTime}
                onChange={(e) => setRunTime(e.target.value)}
                className={`font-mono text-sm ${!isTimeValid ? "border-destructive text-destructive" : ""}`}
                required
              />

              {!isTimeValid ? (
                <p className="text-xs text-destructive flex items-center gap-1 mt-1 font-medium">
                  <AlertCircle className="size-3.5 shrink-0" />
                  Horário fora do intervalo comercial. Escolha entre 08:00 e 18:00.
                </p>
              ) : (
                <p className="text-[11px] text-muted-foreground">
                  Disparo exclusivo via WhatsApp em dias úteis no fuso de Belém (UTC-3).
                </p>
              )}
            </div>

            <div className="rounded-md border border-emerald-500/20 bg-emerald-500/5 p-3 text-xs text-muted-foreground space-y-1">
              <div className="font-semibold text-emerald-600 dark:text-emerald-400 flex items-center gap-1.5">
                <ShieldCheck className="size-4" /> Regras Operacionais Aplicadas (WhatsApp):
              </div>
              <ul className="list-disc pl-4 space-y-0.5 text-[11px]">
                <li>
                  Canal único: <strong>somente WhatsApp</strong> com validação de Opt-Out no SAP (
                  <code>U_RecebePesquisa</code>).
                </li>
                <li>
                  Disparos ocorrem <strong>apenas em dias úteis</strong> (08:00 às 18:00).
                </li>
              </ul>
            </div>
          </div>

          <DialogFooter className="p-4 pt-3 border-t border-border/50 bg-muted/20 shrink-0 flex items-center justify-end gap-2">
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              Cancelar
            </Button>
            <Button type="submit" disabled={isSaving || !templateId || !isTimeValid}>
              {isSaving ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
              Salvar Agendamento
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
