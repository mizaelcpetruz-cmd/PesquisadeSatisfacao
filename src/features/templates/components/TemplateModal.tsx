import { useState, useEffect } from "react";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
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
  Power,
  ClipboardList,
  Cake,
  Megaphone,
  LogOut,
  Smartphone,
  Link2,
  Factory,
} from "lucide-react";
import { listZenviaTemplates } from "../templates.functions";
import {
  getNormalizedCategory,
  getTemplateAudience,
  isTemplateActive,
  type MessageTemplateItem,
  type NpsAudienceType,
  type TemplateCategory,
} from "../types";
import {
  DEFAULT_SEQUENCE_GREETING_BODY,
  isSequenceTemplate,
} from "@/features/surveys/sequence";

export type SimpleTemplateKind = "nps" | "nps_fornecedor" | "aniversario" | "campanha" | "sair";

const TEMPLATE_KIND_OPTIONS: Array<{
  value: SimpleTemplateKind;
  title: string;
  desc: string;
  icon: typeof ClipboardList;
}> = [
  {
    value: "nps",
    title: "NPS Cliente",
    desc: "Saudação inicial + perguntas em sequência",
    icon: ClipboardList,
  },
  {
    value: "nps_fornecedor",
    title: "NPS Fornecedor",
    desc: "Pesquisa 0 a 10 para pedidos de compra SAP",
    icon: Factory,
  },
  {
    value: "aniversario",
    title: "Aniversário",
    desc: "Mensagem de felicitação de aniversário",
    icon: Cake,
  },
  {
    value: "campanha",
    title: "Outras Campanhas",
    desc: "Datas comemorativas ou qualquer outra campanha",
    icon: Megaphone,
  },
  {
    value: "sair",
    title: "Descadastro",
    desc: "Confirmação enviada quando o cliente responde SAIR",
    icon: LogOut,
  },
];

const DEFAULT_CAMPAIGN_ZENVIA_ID = "20bcda91-f1e8-4d1a-84f5-9a4103ce7e82";
const DEFAULT_CAMPAIGN_ZENVIA_TEXT =
  "Olá, {{cliente}}! A equipe Petruz passa para desejar {{mensagem}} para você.\n\nAgradecemos pela parceria de sempre!";

const DEFAULT_BODY_BY_KIND: Record<SimpleTemplateKind, string> = {
  nps: DEFAULT_SEQUENCE_GREETING_BODY,
  nps_fornecedor:
    "Olá, {{nome_contato}}! Como foi sua experiência com a Petruz no pedido de compra {{numero_pedido}}? De 0 a 10, quanto você recomendaria a Petruz como parceira comercial? Sua opinião é muito importante para nós.",
  aniversario: `Olá {{cliente}}! A equipe Petruz deseja um feliz aniversário e um novo ciclo cheio de saúde, sucesso e realizações!
Confira nossa homenagem especial: {{link_interacao}}`,
  campanha: "um Feliz Natal, repleto de paz, alegria e bons momentos",
  sair: `Você foi descadastrado com sucesso das nossas mensagens. Agradecemos sua atenção e parceria! Caso deseje voltar a receber no futuro, fale conosco.`,
};

const DEFAULT_NAME_BY_KIND: Record<SimpleTemplateKind, string> = {
  nps: "Pesquisa de Satisfação (Saudação + Perguntas)",
  nps_fornecedor: "Pesquisa NPS Fornecedor (0 a 10)",
  aniversario: "Mensagem de Aniversário",
  campanha: "Campanha / Data Comemorativa",
  sair: "Confirmação de Descadastro (SAIR)",
};

export function stripInternalTemplatePrefix(name: string): string {
  return name
    .replace(
      /^\s*(?:\[6\s*PERGUNTAS\]|\[FORNECEDOR\]|\[NPS\s+FORNECEDOR\]|\[REATIVA[ÇC][ÃA]O(?:\s+\d+d)?\]|\[ANIVERS[ÁA]RIO(?:\s+(?:CLIENTE|EMPRESA))?\]|\[PONTUAL\]|\[RELACIONAMENTO\]|\[\s*\d+\s*[-aà]\s*\d+\s*\])\s*/i,
      "",
    )
    .trim();
}

export function getSimpleKindFromTemplate(tpl: {
  type?: string | null;
  name?: string | null;
  audience_type?: string | null;
}): SimpleTemplateKind {
  if (getTemplateAudience(tpl) === "supplier") return "nps_fornecedor";
  if (isSequenceTemplate(tpl.name)) return "nps";
  const cat = getNormalizedCategory(tpl.type, tpl.name);
  if (cat === "aniversario_cliente" || cat === "aniversario_empresa") return "aniversario";
  if (cat === "pontual" || cat === "reativacao") return "campanha";
  if (cat === "sair") return "sair";
  return "nps";
}

function renderSamplePreview(text: string): string {
  return text
    .replace(/\{\{\s*nome(?:_cliente)?\s*\}\}/gi, "Maria")
    .replace(/\{\{\s*nome_contato\s*\}\}/gi, "Carlos (Fornecedor)")
    .replace(/\{\{\s*(?:cliente|razao_social)\s*\}\}/gi, "Supermercado Exemplo")
    .replace(/\{\{\s*fornecedor\s*\}\}/gi, "Fornecedor Exemplo Ltda")
    .replace(/\{\{\s*(?:numero_nf|numero_pedido)\s*\}\}/gi, "12345")
    .replace(/\{\{\s*data\s*\}\}/gi, "04/12/2026")
    .replace(/\{\{\s*link_interacao\s*\}\}/gi, "https://nps.petruz.com/c/exemplo");
}

interface TemplateModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  editingTemplate: MessageTemplateItem | null;
  defaultKind?: SimpleTemplateKind;
  onSave: (data: {
    id?: string;
    name: string;
    body: string;
    type: string;
    audienceType: NpsAudienceType;
    minScore?: number | null;
    maxScore?: number | null;
    isDefault: boolean;
    active: boolean;
    zenviaTemplateId?: string | null;
  }) => Promise<void>;
  isSaving: boolean;
}

export function TemplateModal({
  open,
  onOpenChange,
  editingTemplate,
  defaultKind = "nps",
  onSave,
  isSaving,
}: TemplateModalProps) {
  const [kind, setKind] = useState<SimpleTemplateKind>(defaultKind);
  const [supplierSubType, setSupplierSubType] = useState<"inicial" | "intervalo" | "sair">("inicial");
  const [minScore, setMinScore] = useState(0);
  const [maxScore, setMaxScore] = useState(6);
  const [name, setName] = useState("");
  const [body, setBody] = useState("");
  const [isDefault, setIsDefault] = useState(false);
  const [active, setActive] = useState(true);
  const [zenviaTemplateId, setZenviaTemplateId] = useState("");
  const [campaignUrl, setCampaignUrl] = useState("");
  const [showPreview, setShowPreview] = useState(false);

  const listZenviaFn = useServerFn(listZenviaTemplates);

  const { data: zenviaTemplates = [], isLoading: isLoadingZenvia } = useQuery({
    queryKey: ["zenvia-templates-approved"],
    queryFn: () => listZenviaFn(),
    enabled: open,
    staleTime: 60_000,
  });

  useEffect(() => {
    if (!open) return;
    setShowPreview(false);
    setCampaignUrl("");

    if (editingTemplate) {
      const detectedKind = getSimpleKindFromTemplate(editingTemplate);
      setKind(detectedKind);
      if (detectedKind === "nps_fornecedor") {
        const cat = getNormalizedCategory(editingTemplate.type, editingTemplate.name);
        setSupplierSubType(cat === "intervalo" ? "intervalo" : cat === "sair" ? "sair" : "inicial");
        setMinScore(editingTemplate.min_score ?? 0);
        setMaxScore(editingTemplate.max_score ?? 6);
      } else {
        setSupplierSubType("inicial");
      }
      setName(stripInternalTemplatePrefix(editingTemplate.name) || editingTemplate.name);
      setBody(editingTemplate.body);
      setIsDefault(editingTemplate.is_default);
      setActive(isTemplateActive(editingTemplate));
      setZenviaTemplateId(editingTemplate.zenvia_template_id || "");
    } else {
      setKind(defaultKind);
      setSupplierSubType("inicial");
      setMinScore(0);
      setMaxScore(6);
      setName(DEFAULT_NAME_BY_KIND[defaultKind]);
      setBody(DEFAULT_BODY_BY_KIND[defaultKind]);
      setIsDefault(false);
      setActive(true);
      setZenviaTemplateId(defaultKind === "campanha" ? DEFAULT_CAMPAIGN_ZENVIA_ID : "");
    }
  }, [editingTemplate, open, defaultKind]);

  const handleSelectKind = (nextKind: SimpleTemplateKind) => {
    setKind(nextKind);
    setSupplierSubType("inicial");
    setShowPreview(false);
    setCampaignUrl("");
    if (!editingTemplate) {
      setName(DEFAULT_NAME_BY_KIND[nextKind]);
      setBody(DEFAULT_BODY_BY_KIND[nextKind]);
      setZenviaTemplateId(nextKind === "campanha" ? DEFAULT_CAMPAIGN_ZENVIA_ID : "");
    }
  };

  const handleSelectZenviaTemplate = (tplId: string) => {
    setZenviaTemplateId(tplId);
    const found = zenviaTemplates.find((t) => t.id === tplId);
    if (found) {
      const hasMensagemField = found.fields?.includes("mensagem") ?? false;
      if (found.text && !hasMensagemField) {
        setBody(found.text);
      }
      if (!name.trim()) setName(found.name);
    }
  };

  const insertCampaignUrl = () => {
    const cleanUrl = campaignUrl.trim();
    if (!cleanUrl) return;
    setBody((prev) =>
      prev.endsWith("\n") || prev.endsWith(" ") || prev.length === 0
        ? `${prev}${cleanUrl}`
        : `${prev}\n${cleanUrl}`,
    );
    setCampaignUrl("");
  };

  const selectedZenviaTemplate = zenviaTemplates.find((t) => t.id === zenviaTemplateId);
  const usesMensagemField = Boolean(
    selectedZenviaTemplate?.fields?.includes("mensagem") ||
      (kind === "campanha" && (!selectedZenviaTemplate || zenviaTemplateId === DEFAULT_CAMPAIGN_ZENVIA_ID)),
  );

  const insertVariable = (variable: string) => {
    setBody((prev) =>
      prev.endsWith(" ") || prev.length === 0 ? `${prev}${variable}` : `${prev} ${variable}`,
    );
  };

  const isOutbound =
    kind !== "sair" && !(kind === "nps_fornecedor" && supplierSubType !== "inicial");

  const zenviaFieldVars = (selectedZenviaTemplate?.fields ?? [])
    .filter((f) => f && f !== "nome" && f !== "START" && f !== "EXIT" && !(usesMensagemField && f === "mensagem"))
    .map((f) => `{{${f}}}`);

  const defaultVars =
    kind === "sair"
      ? []
      : kind === "nps_fornecedor"
        ? ["{{nome_contato}}", "{{fornecedor}}", "{{numero_pedido}}", "{{data}}"]
        : kind === "nps"
          ? ["{{cliente}}", "{{numero_nf}}", "{{data}}"]
          : kind === "campanha"
            ? ["{{cliente}}"]
            : ["{{cliente}}", "{{data}}", "{{link_interacao}}"];

  const availableVars =
    kind === "sair"
      ? []
      : selectedZenviaTemplate && (selectedZenviaTemplate.fields?.length ?? 0) > 0
        ? zenviaFieldVars
        : defaultVars;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    const cleanName = stripInternalTemplatePrefix(name.trim()) || DEFAULT_NAME_BY_KIND[kind];
    let finalName = cleanName;
    let effectiveType: TemplateCategory = "inicial";
    let audienceType: NpsAudienceType = "customer";
    let finalMinScore: number | null = null;
    let finalMaxScore: number | null = null;

    if (kind === "nps_fornecedor") {
      audienceType = "supplier";
      effectiveType = supplierSubType;
      finalName = `[FORNECEDOR] ${cleanName}`;
      if (supplierSubType === "intervalo") {
        finalMinScore = Math.min(minScore, maxScore);
        finalMaxScore = Math.max(minScore, maxScore);
      }
    } else if (kind === "nps") {
      effectiveType = "inicial";
      finalName = `[6 PERGUNTAS] ${cleanName}`;
    } else if (kind === "aniversario") {
      effectiveType = "aniversario_cliente";
      finalName = `[ANIVERSÁRIO CLIENTE] ${cleanName}`;
    } else if (kind === "campanha") {
      effectiveType = "pontual";
      finalName = `[PONTUAL] ${cleanName}`;
    } else {
      effectiveType = "sair";
      finalName =
        cleanName.toLowerCase().includes("sair") || cleanName.toLowerCase().includes("descadastro")
          ? cleanName
          : `${cleanName} (SAIR)`;
    }

    await onSave({
      id: editingTemplate?.id,
      name: finalName,
      body,
      type: effectiveType,
      audienceType,
      minScore: finalMinScore,
      maxScore: finalMaxScore,
      isDefault,
      active,
      zenviaTemplateId: isOutbound ? zenviaTemplateId.trim() || null : null,
    });
  };

  const busy = isSaving;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="w-[95vw] sm:max-w-3xl max-h-[90vh] flex flex-col p-0 overflow-hidden shadow-2xl">
        <form onSubmit={handleSubmit} className="flex flex-col h-full max-h-[90vh] overflow-hidden">
          <DialogHeader className="px-6 py-4 border-b border-border/50 shrink-0">
            <DialogTitle className="text-base font-semibold">
              {editingTemplate ? "Editar Modelo de Mensagem" : "Novo Modelo de Mensagem"}
            </DialogTitle>
          </DialogHeader>

          <div className="flex-1 overflow-y-auto px-6 py-5 space-y-5">
            {/* SOMENTE OS 4 TIPOS PERMITIDOS */}
            <div className="space-y-2">
              <Label className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">
                Tipo de Mensagem
              </Label>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                {TEMPLATE_KIND_OPTIONS.map((opt) => {
                  const Icon = opt.icon;
                  const selected = kind === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      onClick={() => handleSelectKind(opt.value)}
                      className={`flex items-start gap-3 rounded-lg border p-3 text-left transition-all cursor-pointer ${
                        selected
                          ? "border-primary bg-primary/10 ring-1 ring-primary/30"
                          : "border-border/70 bg-background hover:bg-muted/30"
                      }`}
                    >
                      <div
                        className={`mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-md ${
                          selected
                            ? "bg-primary text-primary-foreground"
                            : "bg-muted text-muted-foreground"
                        }`}
                      >
                        <Icon className="size-4" />
                      </div>
                      <div className="min-w-0">
                        <div className="text-xs font-semibold text-foreground">{opt.title}</div>
                        <div className="text-[11px] text-muted-foreground leading-snug mt-0.5">
                          {opt.desc}
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* CONTEÚDO: MENSAGEM PRINCIPAL (OU SAUDAÇÃO DO NPS) */}
            <div
              className={`space-y-4 ${kind !== "nps" ? "pt-1 border-t border-border/50" : ""}`}
            >
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className={`space-y-1.5 ${!isOutbound && kind !== "nps_fornecedor" ? "sm:col-span-2" : ""}`}>
                    <Label htmlFor="tpl-name" className="text-xs font-medium">
                      Nome do Modelo
                    </Label>
                    <Input
                      id="tpl-name"
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      placeholder={DEFAULT_NAME_BY_KIND[kind]}
                      className="h-9"
                      required
                    />
                  </div>

                  {kind === "nps_fornecedor" && (
                    <div className="space-y-1.5">
                      <Label className="text-xs font-medium">Etapa do NPS Fornecedor</Label>
                      <Select
                        value={supplierSubType}
                        onValueChange={(v) =>
                          setSupplierSubType(v as "inicial" | "intervalo" | "sair")
                        }
                      >
                        <SelectTrigger className="h-9 text-xs">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="inicial" className="text-xs">
                            Mensagem Inicial (0 a 10)
                          </SelectItem>
                          <SelectItem value="intervalo" className="text-xs">
                            Resposta por Faixa de Nota
                          </SelectItem>
                          <SelectItem value="sair" className="text-xs">
                            Encerramento / Descadastro (SAIR)
                          </SelectItem>
                        </SelectContent>
                      </Select>
                    </div>
                  )}

                  {kind === "nps_fornecedor" && supplierSubType === "intervalo" && (
                    <div className="sm:col-span-2 grid grid-cols-2 gap-3 rounded-lg border border-border/60 bg-muted/20 p-3">
                      <div className="space-y-1">
                        <Label htmlFor="min-score" className="text-xs">
                          Nota Mínima (0 a 10)
                        </Label>
                        <Input
                          id="min-score"
                          type="number"
                          min={0}
                          max={10}
                          value={minScore}
                          onChange={(e) => setMinScore(Number(e.target.value))}
                          className="h-8 text-xs"
                        />
                      </div>
                      <div className="space-y-1">
                        <Label htmlFor="max-score" className="text-xs">
                          Nota Máxima (0 a 10)
                        </Label>
                        <Input
                          id="max-score"
                          type="number"
                          min={0}
                          max={10}
                          value={maxScore}
                          onChange={(e) => setMaxScore(Number(e.target.value))}
                          className="h-8 text-xs"
                        />
                      </div>
                    </div>
                  )}

                  {isOutbound && (
                    <div className="space-y-2">
                      <div className="flex items-center justify-between">
                        <Label htmlFor="zenvia-id" className="text-xs font-medium">
                          Template Aprovado na Zenvia (ID / Endereço)
                        </Label>
                        {isLoadingZenvia && (
                          <span className="text-[10px] text-muted-foreground flex items-center gap-1">
                            <Loader2 className="size-3 animate-spin" /> Buscando...
                          </span>
                        )}
                      </div>

                      {zenviaTemplates.length > 0 && (
                        <Select value={zenviaTemplateId} onValueChange={handleSelectZenviaTemplate}>
                          <SelectTrigger className="h-9 text-xs">
                            <SelectValue placeholder="Selecionar template aprovado da Zenvia (opcional)" />
                          </SelectTrigger>
                          <SelectContent>
                            {zenviaTemplates.map((zt) => (
                              <SelectItem key={zt.id} value={zt.id} className="text-xs">
                                <span className="font-medium">{zt.name}</span>
                                <span className="text-[10px] text-muted-foreground ml-1.5">
                                  ({zt.id.slice(0, 8)}...)
                                </span>
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      )}

                      <Input
                        id="zenvia-id"
                        value={zenviaTemplateId}
                        onChange={(e) => setZenviaTemplateId(e.target.value)}
                        placeholder="Cole ou confira o ID do template da Zenvia (ex: 20bcda91-...)"
                        className="h-9 text-xs font-mono"
                      />

                      {selectedZenviaTemplate && (
                        <div className="rounded-md border border-border/60 bg-muted/30 px-3 py-2 text-[11px] space-y-1">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="font-medium text-foreground">
                              Template Zenvia: {selectedZenviaTemplate.name}
                            </span>
                            <span className="font-mono text-[10px] text-muted-foreground">
                              Código: {selectedZenviaTemplate.id}
                            </span>
                          </div>
                          {selectedZenviaTemplate.fields && selectedZenviaTemplate.fields.length > 0 && (
                            <p className="text-muted-foreground">
                              Campos na Zenvia:{" "}
                              <span className="font-mono text-foreground">
                                {selectedZenviaTemplate.fields.map((f) => `{{${f}}}`).join(", ")}
                              </span>
                            </p>
                          )}
                          {selectedZenviaTemplate.text && (
                            <p className="text-muted-foreground whitespace-pre-wrap border-t border-border/40 pt-1">
                              {selectedZenviaTemplate.text}
                            </p>
                          )}
                        </div>
                      )}

                      {usesMensagemField && (
                        <div className="rounded-md border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-[11px] text-emerald-700 dark:text-emerald-300">
                          Este template usa <code className="font-mono">{"{{mensagem}}"}</code>. Escreva abaixo apenas o
                          conteúdo de <code className="font-mono">{"{{mensagem}}"}</code> (não repita o texto acima da Zenvia).
                        </div>
                      )}
                    </div>
                  )}
                </div>

                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <Label htmlFor="tpl-body" className="text-xs font-medium">
                      {kind === "nps"
                        ? "Mensagem de Saudação (enviada primeiro no WhatsApp)"
                        : usesMensagemField
                          ? "Conteúdo da variável {{mensagem}} (enviado dentro do template Zenvia)"
                          : "Mensagem Enviada no WhatsApp"}
                    </Label>
                    <button
                      type="button"
                      onClick={() => setShowPreview((p) => !p)}
                      className="text-[11px] text-primary hover:underline flex items-center gap-1 cursor-pointer"
                    >
                      <Smartphone className="size-3" />
                      {showPreview ? "Voltar para edição" : "Ver prévia de exemplo"}
                    </button>
                  </div>

                  {showPreview ? (
                    <div className="rounded-lg border border-emerald-500/25 bg-emerald-500/5 p-3.5 text-xs whitespace-pre-wrap leading-relaxed min-h-[118px] text-foreground">
                      {usesMensagemField
                        ? renderSamplePreview(
                            (selectedZenviaTemplate?.text || DEFAULT_CAMPAIGN_ZENVIA_TEXT).replace(
                              /\{\{\s*mensagem\s*\}\}/gi,
                              renderSamplePreview(body).replace(/[\r\n\t]+/g, " ").trim(),
                            ),
                          )
                        : renderSamplePreview(body)}
                    </div>
                  ) : (
                    <Textarea
                      id="tpl-body"
                      value={body}
                      onChange={(e) => setBody(e.target.value)}
                      rows={5}
                      required
                      className="text-xs leading-relaxed"
                    />
                  )}

                  {isOutbound && !showPreview && (
                    <div className="space-y-1.5 rounded-lg border border-border/60 bg-muted/20 p-3">
                      <Label htmlFor="campaign-url" className="text-xs font-medium flex items-center gap-1.5">
                        <Link2 className="size-3.5 text-primary" />
                        Link da Campanha / Zenvia (URL opcional)
                      </Label>
                      <div className="flex items-center gap-2">
                        <Input
                          id="campaign-url"
                          type="url"
                          value={campaignUrl}
                          onChange={(e) => setCampaignUrl(e.target.value)}
                          placeholder="https://..."
                          className="h-8 text-xs font-mono flex-1"
                        />
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={insertCampaignUrl}
                          disabled={!campaignUrl.trim()}
                          className="h-8 text-xs shrink-0"
                        >
                          + Inserir link na mensagem
                        </Button>
                      </div>
                      <p className="text-[11px] text-muted-foreground">
                        Cole aqui o endereço da campanha ou formulário da Zenvia e clique para adicionar ao texto acima.
                      </p>
                    </div>
                  )}

                  {availableVars.length > 0 && !showPreview && (
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-[11px] text-muted-foreground mr-1">Inserir dado:</span>
                      {availableVars.map((v) => (
                        <button
                          key={v}
                          type="button"
                          onClick={() => insertVariable(v)}
                          className={`px-2 py-0.5 rounded text-[11px] font-mono border transition-colors cursor-pointer ${
                            v === "{{link_interacao}}"
                              ? "bg-primary/10 text-primary border-primary/30 hover:bg-primary/20 font-medium"
                              : "bg-muted/50 text-foreground border-border hover:bg-muted"
                          }`}
                        >
                          + {v}
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-5 pt-2 border-t border-border/50">
                  <div className="flex items-center space-x-2">
                    <Checkbox
                      id="tpl-active"
                      checked={active}
                      onCheckedChange={(checked) => setActive(!!checked)}
                    />
                    <Label
                      htmlFor="tpl-active"
                      className="text-xs font-medium cursor-pointer flex items-center gap-1.5"
                    >
                      <Power
                        className={`size-3.5 ${active ? "text-emerald-500" : "text-muted-foreground"}`}
                      />
                      Modelo ativo
                    </Label>
                  </div>

                  <div className="flex items-center space-x-2">
                    <Checkbox
                      id="tpl-default"
                      checked={isDefault}
                      onCheckedChange={(checked) => setIsDefault(!!checked)}
                    />
                    <Label htmlFor="tpl-default" className="text-xs font-normal cursor-pointer">
                      Definir como padrão deste tipo
                    </Label>
                  </div>
                </div>
            </div>
            </div>

          <DialogFooter className="px-6 py-3.5 border-t border-border/50 bg-muted/20 shrink-0 flex items-center justify-end gap-2">
            <Button type="button" variant="outline" size="sm" onClick={() => onOpenChange(false)}>
              Cancelar
            </Button>
            <Button type="submit" size="sm" disabled={busy}>
              {busy ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
              {editingTemplate ? "Salvar Alterações" : "Criar Modelo"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
