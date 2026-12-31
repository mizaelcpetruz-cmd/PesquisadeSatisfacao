import { useState, useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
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
import {
  Loader2,
  Calendar,
  ShieldCheck,
  AlertCircle,
  RotateCcw,
  Eye,
  CheckCircle2,
  Plus,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { isCommercialHour } from "@/core/utils/date.utils";
import {
  getNormalizedCategory,
  getTemplateAudience,
  isTemplateActive,
} from "@/features/templates/types";
import { getSapSubgroupsList } from "@/features/settings/settings.functions";
import { previewOneOffCampaign } from "../schedules.functions";
import type { OneOffCampaignPreviewResult } from "../types";

export type DispatchCategory =
  | "nps"
  | "supplier_nps"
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
    maxDispatchesPerRun?: number | null;
    previewConfirmed?: boolean;
  }) => Promise<void>;
  isSaving: boolean;
}

const DISPATCH_CATEGORIES: Array<{ value: DispatchCategory; label: string }> = [
  { value: "nps", label: "📊 NPS Cliente (Notas Fiscais SAP)" },
  { value: "supplier_nps", label: "🏭 NPS Fornecedor (Pedidos de Compra SAP)" },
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
  const [maxDispatchesText, setMaxDispatchesText] = useState("");
  const [audienceCardCodesText, setAudienceCardCodesText] = useState("");
  const [excludedGroups, setExcludedGroups] = useState<string[]>([]);
  const [excludedSubgroups, setExcludedSubgroups] = useState<string[]>([]);
  const [selectedGroupToExclude, setSelectedGroupToExclude] = useState("");
  const [selectedSubgroupToExclude, setSelectedSubgroupToExclude] = useState("");

  // Item 8: One-off campaign preview state
  const [previewResult, setPreviewResult] = useState<OneOffCampaignPreviewResult | null>(null);
  const [isPreviewLoading, setIsPreviewLoading] = useState(false);
  const [previewConfirmed, setPreviewConfirmed] = useState(false);

  const previewCampaignFn = useServerFn(previewOneOffCampaign);
  const getSubgroupsFn = useServerFn(getSapSubgroupsList);

  const { data: sapSubgroups = [] } = useQuery({
    queryKey: ["sap-subgroups-catalog"],
    queryFn: () => getSubgroupsFn(),
    enabled: open,
    staleTime: 5 * 60_000,
  });

  const sapGroups = useMemo(() => {
    const map = new Map<string, string>();
    for (const sg of sapSubgroups) {
      if (sg.groupCode && !map.has(sg.groupCode)) {
        map.set(sg.groupCode, sg.groupName || `Grupo ${sg.groupCode}`);
      }
    }
    return Array.from(map.entries())
      .map(([groupCode, groupName]) => ({ groupCode, groupName }))
      .sort((a, b) => a.groupName.localeCompare(b.groupName));
  }, [sapSubgroups]);

  const matchingTemplates = templates.filter((template) => {
    if (!isTemplateActive(template)) return false;
    const category = getNormalizedCategory(template.type, template.name);
    const audience = getTemplateAudience(template);
    if (dispatchCategory === "nps") return audience === "customer" && category === "inicial";
    if (dispatchCategory === "supplier_nps") return audience === "supplier" && category === "inicial";
    if (dispatchCategory === "winback") return category === "reativacao" || category === "pontual";
    if (dispatchCategory === "customer_birthday" || dispatchCategory === "company_anniversary") {
      return category === "aniversario_cliente" || category === "aniversario_empresa";
    }
    return category === "pontual";
  });

  const isTimeValid = useMemo(() => isCommercialHour(runTime), [runTime]);

  const parsedAudienceCardCodes = useMemo(
    () => [
      ...new Set(
        audienceCardCodesText
          .split(/[\s,;]+/)
          .map((value) => value.trim())
          .filter(Boolean),
      ),
    ],
    [audienceCardCodesText],
  );

  const combinedOneOffAudience = useMemo(
    () => [
      ...excludedGroups.map((g) => `EXCLUDE_GROUP:${g}`),
      ...excludedSubgroups.map((sg) => `EXCLUDE_SUBGROUP:${sg}`),
      ...parsedAudienceCardCodes,
    ],
    [excludedGroups, excludedSubgroups, parsedAudienceCardCodes],
  );

  const handleDispatchCategoryChange = (cat: DispatchCategory) => {
    setDispatchCategory(cat);
    setPreviewResult(null);
    setPreviewConfirmed(false);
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

  const handleRunPreview = async () => {
    if (parsedAudienceCardCodes.some((code) => !/^[A-Za-z0-9._-]{1,50}$/.test(code))) {
      return toast.error("A lista contém um CardCode SAP inválido.");
    }

    setIsPreviewLoading(true);
    setPreviewConfirmed(false);
    try {
      const res = await previewCampaignFn({
        data: { audienceCardCodes: combinedOneOffAudience },
      });
      setPreviewResult(res);
      toast.success("Prévia consultada no SAP com sucesso!");
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Falha ao consultar prévia no SAP.";
      toast.error(msg);
    } finally {
      setIsPreviewLoading(false);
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

    if (dispatchCategory === "one_off") {
      if (parsedAudienceCardCodes.some((code) => !/^[A-Za-z0-9._-]{1,50}$/.test(code))) {
        return toast.error("A lista contém um CardCode SAP inválido.");
      }
      if (!previewResult || !previewConfirmed) {
        return toast.warning(
          "Consulte a prévia dos destinatários no SAP e marque a confirmação antes de ativar a campanha.",
        );
      }
    }

    let encodedPeriod = periodType;
    let finalName = name.trim();

    if (dispatchCategory === "nps" || dispatchCategory === "supplier_nps") {
      let basePeriod = periodType;
      if (periodType === "week") {
        basePeriod = `week:${weekday}`;
      } else if (periodType === "month") {
        basePeriod = `month:${monthDay}`;
      }
      encodedPeriod = dispatchCategory === "supplier_nps" ? `supplier:${basePeriod}` : basePeriod;
      if (dispatchCategory === "supplier_nps" && !finalName.toUpperCase().includes("[FORNECEDOR]")) {
        finalName = `[FORNECEDOR] ${finalName}`;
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

    const parsedCap = maxDispatchesText.trim()
      ? Math.max(1, parseInt(maxDispatchesText.trim(), 10) || 0)
      : null;

    await onSave({
      name: finalName,
      period: encodedPeriod,
      templateId,
      runTime,
      audienceCardCodes: dispatchCategory === "one_off" ? combinedOneOffAudience : [],
      maxDispatchesPerRun: parsedCap,
      previewConfirmed: dispatchCategory === "one_off" ? previewConfirmed : undefined,
    });
    setDispatchCategory("nps");
    setName("");
    setPeriodType("yesterday");
    setWeekday("5");
    setMonthDay("20");
    setInactivityDays("120");
    setRunTime("09:00");
    setMaxDispatchesText("");
    setAudienceCardCodesText("");
    setExcludedGroups([]);
    setExcludedSubgroups([]);
    setSelectedGroupToExclude("");
    setSelectedSubgroupToExclude("");
    setPreviewResult(null);
    setPreviewConfirmed(false);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="w-[95vw] sm:max-w-xl max-h-[92vh] flex flex-col p-0 overflow-hidden shadow-2xl">
        <form onSubmit={handleSubmit} className="flex flex-col h-full max-h-[92vh] overflow-hidden">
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
                  min={30}
                  max={730}
                  value={inactivityDays}
                  onChange={(e) => setInactivityDays(e.target.value)}
                  className="bg-background"
                  required
                />
                <p className="text-[11px] text-muted-foreground">
                  Padrão carregado de <strong>Configurações &gt; Geral</strong> (
                  {defaultInactivityDays} dias).
                </p>
              </div>
            )}

            {dispatchCategory === "one_off" && (
              <div className="space-y-3 rounded-lg border border-primary/30 bg-primary/5 p-3.5">
                <div className="rounded-md bg-background/80 border border-border/60 p-2.5 text-[11px] text-muted-foreground space-y-1">
                  <p className="font-semibold text-foreground">
                    Público: Todos os clientes ativos com consentimento no SAP
                  </p>
                  <p>
                    Clientes com <strong>&ldquo;Não quero mais receber mensagens&rdquo;</strong>{" "}
                    (ou sem consentimento) e subgrupos bloqueados nas configurações são ignorados
                    automaticamente.
                  </p>
                </div>

                {/* Excluir Grupos SAP */}
                <div className="space-y-1.5">
                  <Label className="text-xs font-semibold text-foreground">
                    Excluir Grupos SAP (opcional)
                  </Label>
                  <div className="flex gap-2">
                    <Select
                      value={selectedGroupToExclude}
                      onValueChange={setSelectedGroupToExclude}
                    >
                      <SelectTrigger className="h-8 text-xs bg-background flex-1">
                        <SelectValue placeholder="Selecione um grupo para excluir..." />
                      </SelectTrigger>
                      <SelectContent className="max-h-60">
                        {sapGroups
                          .filter((g) => !excludedGroups.includes(g.groupCode))
                          .map((g) => (
                            <SelectItem key={g.groupCode} value={g.groupCode}>
                              {g.groupName} ({g.groupCode})
                            </SelectItem>
                          ))}
                      </SelectContent>
                    </Select>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={!selectedGroupToExclude}
                      onClick={() => {
                        if (!selectedGroupToExclude) return;
                        setExcludedGroups((prev) => [...prev, selectedGroupToExclude]);
                        setSelectedGroupToExclude("");
                        setPreviewResult(null);
                        setPreviewConfirmed(false);
                      }}
                      className="h-8 gap-1 text-xs shrink-0"
                    >
                      <Plus className="size-3.5" /> Excluir
                    </Button>
                  </div>
                  {excludedGroups.length > 0 && (
                    <div className="flex flex-wrap gap-1.5 pt-1">
                      {excludedGroups.map((gCode) => {
                        const grp = sapGroups.find((g) => g.groupCode === gCode);
                        return (
                          <Badge
                            key={gCode}
                            variant="secondary"
                            className="gap-1 text-[11px] pr-1"
                          >
                            {grp ? `${grp.groupName} (${gCode})` : `Grupo ${gCode}`}
                            <button
                              type="button"
                              onClick={() => {
                                setExcludedGroups((prev) => prev.filter((x) => x !== gCode));
                                setPreviewResult(null);
                                setPreviewConfirmed(false);
                              }}
                              className="hover:text-destructive"
                            >
                              <X className="size-3" />
                            </button>
                          </Badge>
                        );
                      })}
                    </div>
                  )}
                </div>

                {/* Excluir Subgrupos SAP */}
                <div className="space-y-1.5">
                  <Label className="text-xs font-semibold text-foreground">
                    Excluir Subgrupos SAP (opcional)
                  </Label>
                  <div className="flex gap-2">
                    <Select
                      value={selectedSubgroupToExclude}
                      onValueChange={setSelectedSubgroupToExclude}
                    >
                      <SelectTrigger className="h-8 text-xs bg-background flex-1">
                        <SelectValue placeholder="Selecione um subgrupo para excluir..." />
                      </SelectTrigger>
                      <SelectContent className="max-h-60">
                        {sapSubgroups
                          .filter((sg) => !excludedSubgroups.includes(sg.Code))
                          .map((sg) => (
                            <SelectItem key={sg.Code} value={sg.Code}>
                              {sg.Name || "(Sem Subgrupo)"} — {sg.groupName}
                            </SelectItem>
                          ))}
                      </SelectContent>
                    </Select>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={!selectedSubgroupToExclude}
                      onClick={() => {
                        if (!selectedSubgroupToExclude) return;
                        setExcludedSubgroups((prev) => [...prev, selectedSubgroupToExclude]);
                        setSelectedSubgroupToExclude("");
                        setPreviewResult(null);
                        setPreviewConfirmed(false);
                      }}
                      className="h-8 gap-1 text-xs shrink-0"
                    >
                      <Plus className="size-3.5" /> Excluir
                    </Button>
                  </div>
                  {excludedSubgroups.length > 0 && (
                    <div className="flex flex-wrap gap-1.5 pt-1">
                      {excludedSubgroups.map((sgCode) => {
                        const sg = sapSubgroups.find((item) => item.Code === sgCode);
                        return (
                          <Badge
                            key={sgCode}
                            variant="secondary"
                            className="gap-1 text-[11px] pr-1"
                          >
                            {sg ? `${sg.Name || "(Sem Subgrupo)"} (${sg.groupName})` : sgCode}
                            <button
                              type="button"
                              onClick={() => {
                                setExcludedSubgroups((prev) => prev.filter((x) => x !== sgCode));
                                setPreviewResult(null);
                                setPreviewConfirmed(false);
                              }}
                              className="hover:text-destructive"
                            >
                              <X className="size-3" />
                            </button>
                          </Badge>
                        );
                      })}
                    </div>
                  )}
                  {excludedGroups.length === 0 && excludedSubgroups.length === 0 && (
                    <p className="text-[11px] text-muted-foreground">
                      Nenhum grupo ou subgrupo marcado — enviará para todos os clientes elegíveis.
                    </p>
                  )}
                </div>

                <details className="text-[11px]">
                  <summary className="cursor-pointer text-muted-foreground hover:text-foreground font-medium">
                    Restringir a CardCodes específicos (opcional)
                  </summary>
                  <div className="pt-2 space-y-1">
                    <textarea
                      id="campaign-card-codes"
                      value={audienceCardCodesText}
                      onChange={(event) => {
                        setAudienceCardCodesText(event.target.value);
                        setPreviewResult(null);
                        setPreviewConfirmed(false);
                      }}
                      placeholder="Deixe vazio para enviar para todos. Ou informe: C00001, C00002"
                      className="min-h-16 w-full rounded-md border bg-background px-3 py-2 text-xs"
                      maxLength={10000}
                    />
                  </div>
                </details>

                <div className="flex items-center justify-between gap-2 pt-1">
                  <p className="text-[11px] text-muted-foreground">
                    A prévia consulta o SAP sem enviar nenhuma mensagem.
                  </p>
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    onClick={handleRunPreview}
                    disabled={isPreviewLoading}
                    className="h-8 gap-1.5 shrink-0"
                  >
                    {isPreviewLoading ? (
                      <Loader2 className="size-3.5 animate-spin" />
                    ) : (
                      <Eye className="size-3.5" />
                    )}
                    Prévia no SAP
                  </Button>
                </div>

                {previewResult && (
                  <div className="rounded-md border border-border/70 bg-background p-3 space-y-2.5 text-xs">
                    <div className="font-semibold text-foreground flex items-center justify-between">
                      <span>Resultado da Prévia no SAP</span>
                      <Badge variant="outline" className="text-[11px]">
                        {previewResult.finalRecipientsCount} destinatário(s) final(is)
                      </Badge>
                    </div>

                    <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 text-[11px]">
                      <div className="p-2 rounded bg-muted/40 border border-border/50">
                        <span className="text-muted-foreground block">Informados:</span>
                        <strong className="text-sm">{previewResult.uniqueInformedCount}</strong>
                      </div>
                      <div className="p-2 rounded bg-muted/40 border border-border/50">
                        <span className="text-muted-foreground block">Encontrados no SAP:</span>
                        <strong className="text-sm">{previewResult.foundCount}</strong>
                      </div>
                      <div className="p-2 rounded bg-emerald-500/10 border border-emerald-500/30 text-emerald-700 dark:text-emerald-400">
                        <span className="block">Destinatários finais:</span>
                        <strong className="text-sm">{previewResult.finalRecipientsCount}</strong>
                      </div>
                      <div className="p-2 rounded bg-rose-500/10 border border-rose-500/30 text-rose-700 dark:text-rose-400">
                        <span className="block">Não encontrados:</span>
                        <strong className="text-sm">{previewResult.notFoundCodes.length}</strong>
                      </div>
                      <div className="p-2 rounded bg-amber-500/10 border border-amber-500/30 text-amber-700 dark:text-amber-400">
                        <span className="block">Sem consentimento:</span>
                        <strong className="text-sm">{previewResult.noConsentCount}</strong>
                      </div>
                      <div className="p-2 rounded bg-amber-500/10 border border-amber-500/30 text-amber-700 dark:text-amber-400">
                        <span className="block">Sem telefone / Subgrupo:</span>
                        <strong className="text-sm">
                          {previewResult.invalidPhoneCount} / {previewResult.blockedSubgroupCount}
                        </strong>
                      </div>
                    </div>

                    {previewResult.notFoundCodes.length > 0 && (
                      <div className="p-2 rounded bg-rose-500/5 border border-rose-500/20 text-[11px]">
                        <span className="font-semibold text-rose-600 dark:text-rose-400">
                          CardCodes não encontrados no SAP:
                        </span>{" "}
                        <span className="font-mono break-all">
                          {previewResult.notFoundCodes.join(", ")}
                        </span>
                      </div>
                    )}

                    <label className="flex items-start gap-2 pt-1 cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={previewConfirmed}
                        onChange={(e) => setPreviewConfirmed(e.target.checked)}
                        className="mt-0.5 rounded border-border"
                      />
                      <span className="text-[11px] font-medium text-foreground">
                        Confirmo que conferi a prévia acima e autorizo a ativação da campanha para{" "}
                        <strong>{previewResult.finalRecipientsCount}</strong> destinatário(s)
                        elegível(is).
                      </span>
                    </label>
                  </div>
                )}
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

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="sch-time" className="flex items-center justify-between">
                  <span>Horário de Execução</span>
                  <span className="text-[10px] font-normal text-muted-foreground">
                    (08:00 às 18:00)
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
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="sch-cap" className="flex items-center justify-between">
                  <span>Limite por Execução</span>
                  <span className="text-[10px] font-normal text-muted-foreground">(Opcional)</span>
                </Label>
                <Input
                  id="sch-cap"
                  type="number"
                  min={1}
                  max={5000}
                  value={maxDispatchesText}
                  onChange={(e) => setMaxDispatchesText(e.target.value)}
                  placeholder="Usar padrão global"
                  className="text-sm"
                />
              </div>
            </div>

            {!isTimeValid ? (
              <p className="text-xs text-destructive flex items-center gap-1 mt-1 font-medium">
                <AlertCircle className="size-3.5 shrink-0" />
                Horário fora do intervalo comercial. Escolha entre 08:00 e 18:00.
              </p>
            ) : (
              <p className="text-[11px] text-muted-foreground">
                Disparo exclusivo via WhatsApp em dias úteis no fuso de Belém (UTC-3). O que exceder
                o limite por execução fica pendente para a próxima rodada.
              </p>
            )}

            <div className="rounded-md border border-emerald-500/20 bg-emerald-500/5 p-3 text-xs text-muted-foreground space-y-1">
              <div className="font-semibold text-emerald-600 dark:text-emerald-400 flex items-center gap-1.5">
                <ShieldCheck className="size-4" /> Regras Operacionais Aplicadas (WhatsApp):
              </div>
              <ul className="list-disc pl-4 space-y-0.5 text-[11px]">
                <li>
                  Canal único: <strong>somente WhatsApp</strong> com validação de consentimento no
                  SAP (<code>U_RecebePesquisa</code>).
                </li>
                <li>
                  Disparos ocorrem <strong>apenas em dias úteis</strong> (08:00 às 18:00), incluindo
                  no primeiro dia útil os aniversários de sábados, domingos e feriados.
                </li>
              </ul>
            </div>
          </div>

          <DialogFooter className="p-4 pt-3 border-t border-border/50 bg-muted/20 shrink-0 flex items-center justify-end gap-2">
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              Cancelar
            </Button>
            <Button
              type="submit"
              disabled={
                isSaving ||
                !templateId ||
                !isTimeValid ||
                (dispatchCategory === "one_off" && (!previewResult || !previewConfirmed))
              }
            >
              {isSaving ? (
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
              ) : dispatchCategory === "one_off" && previewConfirmed ? (
                <CheckCircle2 className="mr-1.5 h-4 w-4" />
              ) : null}
              Salvar Agendamento
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
