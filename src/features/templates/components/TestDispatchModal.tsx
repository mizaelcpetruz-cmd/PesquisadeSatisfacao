import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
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
import { toast } from "sonner";
import {
  Cake,
  CheckCircle2,
  ClipboardList,
  Info,
  Loader2,
  LogOut,
  Megaphone,
  Send,
  Smartphone,
  AlertTriangle,
  RefreshCw,
} from "lucide-react";
import {
  checkTestDispatchButtonStatus,
  getSurveySequenceConfig,
  listZenviaTemplates,
  sendTestWhatsAppDispatch,
} from "../templates.functions";
import { isTemplateActive, type MessageTemplateItem } from "../types";
import {
  getSimpleKindFromTemplate,
  stripInternalTemplatePrefix,
  type SimpleTemplateKind,
} from "./TemplateModal";
import {
  DEFAULT_SEQUENCE_GREETING_BODY,
  DEFAULT_SURVEY_SEQUENCE_CONFIG,
  formatSequenceQuestionMessage,
  isSequenceTemplate,
} from "@/features/surveys/sequence";

const KIND_OPTIONS: Array<{
  value: SimpleTemplateKind;
  title: string;
  desc: string;
  icon: typeof ClipboardList;
}> = [
  {
    value: "nps",
    title: "NPS Cliente",
    desc: "Saudação + perguntas em sequência",
    icon: ClipboardList,
  },
  {
    value: "nps_fornecedor",
    title: "NPS Fornecedor",
    desc: "Pesquisa 0 a 10 (pedido de compra)",
    icon: ClipboardList,
  },
  {
    value: "aniversario",
    title: "Aniversário",
    desc: "Mensagem de felicitação",
    icon: Cake,
  },
  {
    value: "campanha",
    title: "Outras Campanhas",
    desc: "Datas comemorativas ou comunicados",
    icon: Megaphone,
  },
  {
    value: "sair",
    title: "Descadastro",
    desc: "Confirmação ao responder SAIR",
    icon: LogOut,
  },
];

function renderPreviewText(
  text: string,
  sample: { contactName: string; companyName: string; docNum: string },
): string {
  const today = new Date().toLocaleDateString("pt-BR");
  return text
    .replace(/\{\{\s*nome(?:_cliente)?\s*\}\}/gi, sample.contactName || "Maria")
    .replace(/\{\{\s*nome_contato\s*\}\}/gi, sample.contactName || "Carlos")
    .replace(/\{\{\s*(?:cliente|razao_social|fornecedor)\s*\}\}/gi, sample.companyName || "Supermercado Exemplo")
    .replace(/\{\{\s*(?:numero_nf|numero_pedido)\s*\}\}/gi, sample.docNum || "12345")
    .replace(/\{\{\s*data\s*\}\}/gi, today)
    .replace(/\{\{\s*link_(?:interacao|campanha)\s*\}\}/gi, "https://nps.petruz.com/c/teste");
}

interface TestDispatchModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  templates: MessageTemplateItem[];
  initialKind?: SimpleTemplateKind;
  initialTemplateId?: string | null;
}

export function TestDispatchModal({
  open,
  onOpenChange,
  templates,
  initialKind = "nps",
  initialTemplateId = null,
}: TestDispatchModalProps) {
  const qc = useQueryClient();
  const sendTestFn = useServerFn(sendTestWhatsAppDispatch);
  const getSequenceFn = useServerFn(getSurveySequenceConfig);
  const listZenviaFn = useServerFn(listZenviaTemplates);
  const checkButtonsFn = useServerFn(checkTestDispatchButtonStatus);

  const [kind, setKind] = useState<SimpleTemplateKind>(initialKind);
  const [templateId, setTemplateId] = useState<string>("");
  const [npsMode, setNpsMode] = useState<"full_flow" | "question">("full_flow");
  const [questionNumber, setQuestionNumber] = useState<number>(1);
  const [phone, setPhone] = useState<string>("");
  const [contactName, setContactName] = useState<string>("Maria");
  const [companyName, setCompanyName] = useState<string>("Supermercado Exemplo");
  const [docNum, setDocNum] = useState<string>("12345");
  const [lastResult, setLastResult] = useState<{
    ok: boolean;
    phone?: string;
    zenviaMessageId?: string;
    channelMode?: "template" | "text";
    templateId?: string;
    templateName?: string;
    zenviaTemplateId?: string | null;
    testSurveyId?: string | null;
    dispatchedAt?: string;
    interactiveSequenceReady?: boolean;
    error?: string;
  } | null>(null);
  const [buttonCheck, setButtonCheck] = useState<{
    startRecognized: boolean;
    startDetail: string | null;
    sairRecognized: boolean;
    sairDetail: string | null;
    surveyStep: number;
    checkedCount: number;
  } | null>(null);

  const sequenceAudience = kind === "nps_fornecedor" ? "supplier" : "customer";
  const { data: sequenceConfig = DEFAULT_SURVEY_SEQUENCE_CONFIG } = useQuery({
    queryKey: ["survey-sequence-config", sequenceAudience],
    queryFn: () => getSequenceFn({ data: { audience: sequenceAudience } }),
    enabled: open,
  });

  const { data: zenviaTemplates = [] } = useQuery({
    queryKey: ["zenvia-templates-approved"],
    queryFn: () => listZenviaFn(),
    enabled: open,
    staleTime: 60_000,
  });

  const matchingTemplates = useMemo(() => {
    return templates.filter(
      (t) => isTemplateActive(t) && getSimpleKindFromTemplate(t) === kind,
    );
  }, [templates, kind]);

  useEffect(() => {
    if (!open) return;
    setKind(initialKind);
    setNpsMode("full_flow");
    setQuestionNumber(1);
    setLastResult(null);
    setCompanyName((prev) => {
      if (initialKind === "nps_fornecedor" && prev === "Supermercado Exemplo") {
        return "Fornecedor Exemplo Ltda";
      }
      if (initialKind !== "nps_fornecedor" && prev === "Fornecedor Exemplo Ltda") {
        return "Supermercado Exemplo";
      }
      return prev;
    });

    if (initialTemplateId) {
      setTemplateId(initialTemplateId);
    } else {
      const candidates = templates.filter(
        (t) => isTemplateActive(t) && getSimpleKindFromTemplate(t) === initialKind,
      );
      const preferred =
        initialKind === "nps" || initialKind === "nps_fornecedor"
          ? candidates.find((t) => isSequenceTemplate(t.name)) || candidates[0]
          : candidates.find((t) => t.is_default) || candidates[0];
      setTemplateId(preferred?.id || "");
    }
  }, [open, initialKind, initialTemplateId, templates]);

  const handleKindChange = (nextKind: SimpleTemplateKind) => {
    setKind(nextKind);
    setLastResult(null);
    setNpsMode("full_flow");
    setCompanyName((prev) => {
      if (nextKind === "nps_fornecedor" && prev === "Supermercado Exemplo") {
        return "Fornecedor Exemplo Ltda";
      }
      if (nextKind !== "nps_fornecedor" && prev === "Fornecedor Exemplo Ltda") {
        return "Supermercado Exemplo";
      }
      return prev;
    });
    const candidates = templates.filter(
      (t) => isTemplateActive(t) && getSimpleKindFromTemplate(t) === nextKind,
    );
    const preferred =
      nextKind === "nps" || nextKind === "nps_fornecedor"
        ? candidates.find((t) => isSequenceTemplate(t.name)) || candidates[0]
        : candidates.find((t) => t.is_default) || candidates[0];
      nextKind === "nps"
        ? candidates.find((t) => isSequenceTemplate(t.name)) || candidates[0]
        : candidates.find((t) => t.is_default) || candidates[0];
    setTemplateId(preferred?.id || "");
  };

  const selectedTemplate = useMemo(
    () => matchingTemplates.find((t) => t.id === templateId) || matchingTemplates[0] || null,
    [matchingTemplates, templateId],
  );

  const previewText = useMemo(() => {
    if (kind === "nps" && npsMode === "question") {
      return formatSequenceQuestionMessage(questionNumber, sequenceConfig);
    }
    if (kind === "sair") {
      return (
        selectedTemplate?.body ||
        "Você foi descadastrado com sucesso das nossas mensagens. Agradecemos sua atenção e parceria! Caso deseje voltar a receber no futuro, fale conosco."
      );
    }
    if (kind === "nps") {
      return renderPreviewText(selectedTemplate?.body || DEFAULT_SEQUENCE_GREETING_BODY, {
        contactName,
        companyName,
        docNum,
      });
    }
    if (!selectedTemplate) {
      return "Nenhum modelo ativo encontrado nesta categoria. Cadastre um modelo primeiro para testar.";
    }
    return renderPreviewText(selectedTemplate.body, {
      contactName,
      companyName,
      docNum,
    });
  }, [kind, npsMode, questionNumber, sequenceConfig, selectedTemplate, contactName, companyName, docNum]);

  const willUseZenviaTemplate =
    !(kind === "nps" && npsMode === "question") &&
    kind !== "sair" &&
    Boolean(selectedTemplate?.zenvia_template_id);

  const missingRequiredTemplate =
    (kind === "aniversario" || kind === "campanha") && !selectedTemplate;

  const sendMutation = useMutation({
    mutationFn: async () => {
      if (!phone.trim()) {
        throw new Error("Digite o número de WhatsApp com DDD para enviar o teste.");
      }
      return sendTestFn({
        data: {
          kind,
          templateId: selectedTemplate?.id || null,
          phone: phone.trim(),
          contactName: contactName.trim() || "Maria",
          companyName: companyName.trim() || "Supermercado Exemplo",
          docNum: docNum.trim() || "12345",
          npsMode,
          questionNumber: kind === "nps" && npsMode === "question" ? questionNumber : undefined,
        },
      });
    },
    onSuccess: (res) => {
      setButtonCheck(null);
      setLastResult({
        ok: true,
        phone: res.phone,
        zenviaMessageId: res.zenviaMessageId,
        channelMode: res.channelMode,
        templateId: res.templateId,
        templateName: res.templateName,
        zenviaTemplateId: res.zenviaTemplateId,
        testSurveyId: res.testSurveyId,
        dispatchedAt: res.dispatchedAt,
        interactiveSequenceReady: res.interactiveSequenceReady,
      });
      toast.success(`Disparo de teste enviado para ${res.phone}!`);
      qc.invalidateQueries({ queryKey: ["surveys-list"] });
      qc.invalidateQueries({ queryKey: ["dashboard-stats"] });
    },
    onError: (err: unknown) => {
      const msg = err instanceof Error ? err.message : "Erro ao realizar disparo de teste.";
      setLastResult({ ok: false, error: msg });
      toast.error(msg);
    },
  });

  const checkButtonsMutation = useMutation({
    mutationFn: async () => {
      if (!lastResult?.phone || !lastResult?.dispatchedAt) {
        throw new Error("Envie um disparo de teste primeiro para verificar os botões.");
      }
      return checkButtonsFn({
        data: {
          phone: lastResult.phone,
          sinceIso: lastResult.dispatchedAt,
          testSurveyId: lastResult.testSurveyId ?? null,
          zenviaTemplateId: lastResult.zenviaTemplateId ?? null,
        },
      });
    },
    onSuccess: (res) => {
      setButtonCheck(res);
      qc.invalidateQueries({ queryKey: ["nps-button-validation"] });
      if (res.startRecognized || res.sairRecognized) {
        toast.success("Resposta de botão reconhecida pelo fluxo!");
      } else {
        toast.info("Nenhum clique de botão recebido ainda. Toque no botão no WhatsApp e verifique novamente.");
      }
    },
    onError: (err: unknown) => {
      toast.error(err instanceof Error ? err.message : "Erro ao verificar resposta do webhook.");
    },
  });

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setLastResult(null);
    sendMutation.mutate();
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="w-[95vw] sm:max-w-2xl max-h-[90vh] flex flex-col p-0 overflow-hidden shadow-2xl">
        <form onSubmit={handleSubmit} className="flex flex-col h-full max-h-[90vh] overflow-hidden">
          <DialogHeader className="px-6 py-4 border-b border-border/50 shrink-0">
            <DialogTitle className="text-base font-semibold flex items-center gap-2">
              <Send className="size-4 text-primary" />
              Disparo de Teste (WhatsApp)
            </DialogTitle>
          </DialogHeader>

          <div className="flex-1 overflow-y-auto px-6 py-5 space-y-5">
            {/* 1. TIPO DE ENVIO */}
            <div className="space-y-2">
              <Label className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">
                1. Tipo de Envio
              </Label>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                {KIND_OPTIONS.map((opt) => {
                  const Icon = opt.icon;
                  const selected = kind === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      onClick={() => handleKindChange(opt.value)}
                      className={`flex flex-col items-start gap-1.5 rounded-lg border p-2.5 text-left transition-all cursor-pointer ${
                        selected
                          ? "border-primary bg-primary/10 ring-1 ring-primary/30"
                          : "border-border/70 bg-background hover:bg-muted/30"
                      }`}
                    >
                      <Icon
                        className={`size-4 ${selected ? "text-primary" : "text-muted-foreground"}`}
                      />
                      <span className="text-xs font-semibold text-foreground leading-tight">
                        {opt.title}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* 2. NÚMERO DE WHATSAPP */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <Label htmlFor="test-phone" className="text-xs font-medium">
                  Número do WhatsApp (com DDD)
                </Label>
                <Input
                  id="test-phone"
                  type="tel"
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  placeholder="Ex: (91) 98888-7777"
                  className="h-9 font-mono"
                  required
                />
                <p className="text-[11px] text-muted-foreground">
                  O DDI 55 é adicionado automaticamente se não informado.
                </p>
              </div>

              {/* SELETOR DE MODELO OU MODO DO NPS */}
              {kind === "nps" ? (
                <div className="space-y-1.5">
                  <Label className="text-xs font-medium">O que testar no NPS</Label>
                  <Select
                    value={npsMode === "full_flow" ? "full_flow" : `q:${questionNumber}`}
                    onValueChange={(v) => {
                      if (v === "full_flow") {
                        setNpsMode("full_flow");
                      } else {
                        setNpsMode("question");
                        setQuestionNumber(Number(v.replace("q:", "")) || 1);
                      }
                    }}
                  >
                    <SelectTrigger className="h-9 text-xs">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="full_flow" className="text-xs font-medium">
                        Fluxo completo (Saudação → botão Começar ou OK)
                      </SelectItem>
                      {sequenceConfig.questions.map((q, idx) => (
                        <SelectItem key={q.key} value={`q:${idx + 1}`} className="text-xs">
                          Somente Pergunta {idx + 1}: {q.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              ) : (
                <div className="space-y-1.5">
                  <Label className="text-xs font-medium">Modelo a testar</Label>
                  {matchingTemplates.length > 0 ? (
                    <Select
                      value={selectedTemplate?.id || ""}
                      onValueChange={setTemplateId}
                    >
                      <SelectTrigger className="h-9 text-xs">
                        <SelectValue placeholder="Selecione o modelo" />
                      </SelectTrigger>
                      <SelectContent>
                        {matchingTemplates.map((t) => (
                          <SelectItem key={t.id} value={t.id} className="text-xs">
                            {stripInternalTemplatePrefix(t.name) || t.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  ) : (
                    <div className="h-9 flex items-center px-3 rounded-md border border-dashed text-xs text-muted-foreground">
                      {kind === "sair"
                        ? "Usando texto padrão de Descadastro"
                        : "Nenhum modelo cadastrado neste tipo"}
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* 3. DADOS FICTÍCIOS DE TESTE (apenas quando a mensagem usa variáveis) */}
            {kind !== "sair" && !(kind === "nps" && npsMode === "question") && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 rounded-lg border border-border/60 bg-muted/20 p-3">
                <div className="space-y-1">
                  <Label htmlFor="test-company" className="text-[11px] text-muted-foreground">
                    {kind === "nps_fornecedor" ? "{{fornecedor}} (teste)" : "{{cliente}} (teste)"}
                  </Label>
                  <Input
                    id="test-company"
                    value={companyName}
                    onChange={(e) => {
                      setCompanyName(e.target.value);
                      setContactName(e.target.value);
                    }}
                    className="h-8 text-xs bg-background"
                  />
                </div>
                {(kind === "nps" || kind === "nps_fornecedor") && (
                  <div className="space-y-1">
                    <Label htmlFor="test-docnum" className="text-[11px] text-muted-foreground">
                      {kind === "nps_fornecedor"
                        ? "{{numero_pedido}} (teste)"
                        : "{{numero_nf}} (teste)"}
                    </Label>
                    <Input
                      id="test-docnum"
                      value={docNum}
                      onChange={(e) => setDocNum(e.target.value)}
                      className="h-8 text-xs bg-background font-mono"
                    />
                  </div>
                )}
              </div>
            )}

            {/* 4. PRÉVIA + CANAL DE ENVIO */}
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <Label className="text-xs font-medium flex items-center gap-1.5">
                  <Smartphone className="size-3.5 text-emerald-500" />
                  Prévia do que será enviado
                </Label>
                {willUseZenviaTemplate ? (
                  <Badge className="bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border-emerald-500/30 text-[10px]">
                    Template Aprovado Zenvia
                  </Badge>
                ) : (
                  <Badge variant="outline" className="text-[10px] text-amber-600 dark:text-amber-400 border-amber-500/30 bg-amber-500/10">
                    Texto Livre (janela 24h)
                  </Badge>
                )}
              </div>

              <div className="rounded-lg border border-emerald-500/25 bg-emerald-500/5 p-3.5 text-xs whitespace-pre-wrap leading-relaxed text-foreground max-h-[160px] overflow-y-auto">
                {previewText}
              </div>

              {selectedTemplate && (
                <div className="rounded-md border border-border/60 bg-muted/20 px-3 py-2 text-[11px] text-muted-foreground space-y-0.5">
                  <div>
                    <strong>Modelo no sistema:</strong>{" "}
                    {stripInternalTemplatePrefix(selectedTemplate.name) || selectedTemplate.name} (
                    <code className="font-mono">{selectedTemplate.id}</code>)
                  </div>
                  {selectedTemplate.zenvia_template_id && (
                    <div>
                      <strong>Template Zenvia:</strong>{" "}
                      {zenviaTemplates.find((z) => z.id === selectedTemplate.zenvia_template_id)?.name ||
                        "Template vinculado"}{" "}
                      (<code className="font-mono">{selectedTemplate.zenvia_template_id}</code>)
                    </div>
                  )}
                </div>
              )}

              {!willUseZenviaTemplate && !missingRequiredTemplate && (
                <div className="flex items-start gap-2 rounded-md border border-border/60 bg-muted/30 p-2.5 text-[11px] text-muted-foreground">
                  <Info className="size-3.5 shrink-0 mt-0.5 text-primary" />
                  <span>
                    Sem Template Aprovado na Zenvia vinculado, o WhatsApp só entrega texto livre se
                    o número tiver enviado uma mensagem para o número da Petruz nas últimas 24h.
                  </span>
                </div>
              )}
            </div>

            {/* 5. RESULTADO DO DISPARO */}
            {lastResult && (
              <div
                className={`rounded-lg border p-3 text-xs flex items-start gap-2.5 ${
                  lastResult.ok
                    ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                    : "border-destructive/30 bg-destructive/10 text-destructive"
                }`}
              >
                {lastResult.ok ? (
                  <CheckCircle2 className="size-4 shrink-0 mt-0.5" />
                ) : (
                  <AlertTriangle className="size-4 shrink-0 mt-0.5" />
                )}
                <div className="space-y-1 min-w-0">
                  {lastResult.ok ? (
                    <>
                      <p className="font-semibold">
                        Enviado com sucesso para {lastResult.phone}!
                      </p>
                      <p className="text-[11px] opacity-90">
                        ID envio Zenvia: <code className="font-mono">{lastResult.zenviaMessageId}</code>
                      </p>
                      {lastResult.templateId && (
                        <p className="text-[11px] opacity-90">
                          Modelo usado:{" "}
                          <strong>
                            {stripInternalTemplatePrefix(lastResult.templateName || "") ||
                              lastResult.templateName}
                          </strong>{" "}
                          (<code className="font-mono">{lastResult.templateId}</code>)
                          {lastResult.zenviaTemplateId ? (
                            <>
                              {" · "}Template Zenvia:{" "}
                              <strong>
                                {zenviaTemplates.find((z) => z.id === lastResult.zenviaTemplateId)
                                  ?.name || "Vinculado"}
                              </strong>{" "}
                              (<code className="font-mono">{lastResult.zenviaTemplateId}</code>)
                            </>
                          ) : null}
                        </p>
                      )}
                      {lastResult.interactiveSequenceReady && (
                        <div className="pt-2 mt-2 border-t border-emerald-500/25 space-y-2">
                          <p className="text-[11px] font-medium">
                            Toque no botão <strong>COMEÇAR</strong> (ou responda <strong>OK</strong>)
                            no WhatsApp para testar as 6 perguntas, ou toque em <strong>SAIR</strong>{" "}
                            para validar o descadastro (sem alterar o SAP).
                          </p>
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                            <div className="rounded border border-emerald-500/25 bg-background/60 px-2.5 py-2 text-[11px] space-y-0.5">
                              <div className="flex items-center justify-between gap-1">
                                <span className="font-semibold">Botão COMEÇAR</span>
                                <Badge
                                  variant="outline"
                                  className={`text-[10px] ${
                                    buttonCheck?.startRecognized
                                      ? "bg-emerald-500/15 text-emerald-600 border-emerald-500/30"
                                      : "text-muted-foreground"
                                  }`}
                                >
                                  {buttonCheck?.startRecognized ? "Reconhecido" : "Aguardando"}
                                </Badge>
                              </div>
                              {buttonCheck?.startDetail && (
                                <p className="text-[10px] text-muted-foreground">
                                  {buttonCheck.startDetail}
                                </p>
                              )}
                            </div>

                            <div className="rounded border border-emerald-500/25 bg-background/60 px-2.5 py-2 text-[11px] space-y-0.5">
                              <div className="flex items-center justify-between gap-1">
                                <span className="font-semibold">Botão SAIR</span>
                                <Badge
                                  variant="outline"
                                  className={`text-[10px] ${
                                    buttonCheck?.sairRecognized
                                      ? "bg-emerald-500/15 text-emerald-600 border-emerald-500/30"
                                      : "text-muted-foreground"
                                  }`}
                                >
                                  {buttonCheck?.sairRecognized ? "Reconhecido" : "Aguardando"}
                                </Badge>
                              </div>
                              {buttonCheck?.sairDetail && (
                                <p className="text-[10px] text-muted-foreground">
                                  {buttonCheck.sairDetail}
                                </p>
                              )}
                            </div>
                          </div>

                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            onClick={() => checkButtonsMutation.mutate()}
                            disabled={checkButtonsMutation.isPending}
                            className="h-7 text-[11px] gap-1.5 bg-background/80"
                          >
                            {checkButtonsMutation.isPending ? (
                              <Loader2 className="size-3 animate-spin" />
                            ) : (
                              <RefreshCw className="size-3" />
                            )}
                            Verificar reconhecimento dos botões
                          </Button>
                        </div>
                      )}
                    </>
                  ) : (
                    <>
                      <p className="font-semibold">Falha no envio de teste</p>
                      <p className="text-[11px] break-words">{lastResult.error}</p>
                    </>
                  )}
                </div>
              </div>
            )}
          </div>

          <DialogFooter className="px-6 py-3.5 border-t border-border/50 bg-muted/20 shrink-0 flex items-center justify-end gap-2">
            <Button type="button" variant="outline" size="sm" onClick={() => onOpenChange(false)}>
              Fechar
            </Button>
            <Button
              type="submit"
              size="sm"
              disabled={sendMutation.isPending || missingRequiredTemplate || !phone.trim()}
              className="gap-1.5"
            >
              {sendMutation.isPending ? (
                <Loader2 className="size-3.5 animate-spin" />
              ) : (
                <Send className="size-3.5" />
              )}
              {sendMutation.isPending ? "Enviando..." : "Enviar Teste Agora"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
