import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { toast } from "sonner";
import {
  AlertTriangle,
  CheckCircle2,
  Info,
  Loader2,
  RotateCcw,
  Save,
  Send,
  Smartphone,
} from "lucide-react";
import {
  DEFAULT_SEQUENCE_GREETING_BODY,
  DEFAULT_SEQUENCE_GREETING_NAME,
  DEFAULT_SUPPLIER_GREETING_BODY,
  DEFAULT_SUPPLIER_GREETING_NAME,
  DEFAULT_SURVEY_SEQUENCE_CONFIG,
  DEFAULT_SUPPLIER_SURVEY_SEQUENCE_CONFIG,
  MAX_SURVEY_QUESTIONS,
  MIN_SURVEY_QUESTIONS,
  SURVEY_QUESTIONS,
  SUPPLIER_DEFAULT_QUESTIONS,
  formatSequenceQuestionMessage,
  isSequenceTemplate,
  type SurveySequenceConfig,
} from "@/features/surveys/sequence";
import {
  ensureSequenceGreetingTemplate,
  getNpsButtonValidationStatus,
  getSurveySequenceConfig,
  listZenviaTemplates,
  saveSurveySequenceConfig,
  updateMessageTemplate,
} from "../templates.functions";
import {
  PETRUZ_NPS_TEMPLATE_VARIABLES,
  PETRUZ_SUPPLIER_NPS_TEMPLATE_VARIABLES,
  validateZenviaNpsTemplate,
} from "../zenvia-validation";
import {
  getTemplateAudience,
  type MessageTemplateItem,
  type NpsAudienceType,
} from "../types";

interface SurveySequenceEditorProps {
  templates: MessageTemplateItem[];
  audience?: NpsAudienceType;
  onOpenTestDispatch?: () => void;
}

function renderGreetingSample(text: string): string {
  return text
    .replace(/\{\{\s*nome\s*\}\}/gi, "Maria")
    .replace(/\{\{\s*nome_contato\s*\}\}/gi, "Carlos (Fornecedor)")
    .replace(/\{\{\s*cliente\s*\}\}/gi, "Supermercado Exemplo")
    .replace(/\{\{\s*fornecedor\s*\}\}/gi, "Fornecedor Exemplo Ltda")
    .replace(/\{\{\s*(?:numero_nf|numero_pedido)\s*\}\}/gi, "12345")
    .replace(/\{\{\s*data\s*\}\}/gi, "04/12/2026");
}

export function SurveySequenceEditor({
  templates,
  audience = "customer",
  onOpenTestDispatch,
}: SurveySequenceEditorProps) {
  const qc = useQueryClient();
  const getConfigFn = useServerFn(getSurveySequenceConfig);
  const saveConfigFn = useServerFn(saveSurveySequenceConfig);
  const ensureGreetingFn = useServerFn(ensureSequenceGreetingTemplate);
  const updateTplFn = useServerFn(updateMessageTemplate);
  const listZenviaFn = useServerFn(listZenviaTemplates);
  const getButtonValidationFn = useServerFn(getNpsButtonValidationStatus);

  const isSupplier = audience === "supplier";
  const defaultConfig = isSupplier
    ? DEFAULT_SUPPLIER_SURVEY_SEQUENCE_CONFIG
    : DEFAULT_SURVEY_SEQUENCE_CONFIG;
  const defaultGreetingBody = isSupplier
    ? DEFAULT_SUPPLIER_GREETING_BODY
    : DEFAULT_SEQUENCE_GREETING_BODY;
  const defaultGreetingName = isSupplier
    ? DEFAULT_SUPPLIER_GREETING_NAME
    : DEFAULT_SEQUENCE_GREETING_NAME;

  const greetingTemplate =
    templates.find(
      (t) => getTemplateAudience(t) === audience && isSequenceTemplate(t.name),
    ) ??
    (isSupplier
      ? templates.find((t) => getTemplateAudience(t) === "supplier")
      : null) ??
    null;

  const [form, setForm] = useState<SurveySequenceConfig>(defaultConfig);
  const [greetingBody, setGreetingBody] = useState<string>(defaultGreetingBody);
  const [greetingZenviaId, setGreetingZenviaId] = useState<string>("");
  const [subTab, setSubTab] = useState<"saudacao" | "perguntas" | "encerramento">("saudacao");
  const [previewIndex, setPreviewIndex] = useState<number>(0);

  const { data: loadedConfig, isLoading } = useQuery({
    queryKey: ["survey-sequence-config", audience],
    queryFn: () => getConfigFn({ data: { audience } }),
  });

  const { data: zenviaTemplates = [], isLoading: isLoadingZenvia } = useQuery({
    queryKey: ["zenvia-templates-approved"],
    queryFn: () => listZenviaFn(),
    staleTime: 60_000,
  });

  const { data: buttonValidation } = useQuery({
    queryKey: ["nps-button-validation"],
    queryFn: () => getButtonValidationFn(),
    staleTime: 15_000,
  });

  const selectedZenviaTemplate = useMemo(
    () => zenviaTemplates.find((zt) => zt.id === greetingZenviaId.trim()) ?? null,
    [zenviaTemplates, greetingZenviaId],
  );

  const zenviaValidation = useMemo(() => {
    if (!greetingZenviaId.trim()) return null;
    if (selectedZenviaTemplate) {
      return validateZenviaNpsTemplate({
        zenviaText: selectedZenviaTemplate.text,
        declaredFields: selectedZenviaTemplate.fields,
        buttons: selectedZenviaTemplate.buttons,
        localPreviewText: greetingBody,
        audience,
      });
    }
    return validateZenviaNpsTemplate({
      zenviaText: greetingBody,
      localPreviewText: greetingBody,
      audience,
    });
  }, [greetingZenviaId, selectedZenviaTemplate, greetingBody, audience]);

  const trimmedZenviaId = greetingZenviaId.trim();
  const isZenviaLinked = Boolean(trimmedZenviaId);
  const buttonsValidatedForCurrentTemplate = Boolean(
    isZenviaLinked &&
      buttonValidation &&
      (!buttonValidation.zenviaTemplateId ||
        buttonValidation.zenviaTemplateId === trimmedZenviaId) &&
      buttonValidation.startRecognizedAt &&
      buttonValidation.sairRecognizedAt,
  );

  useEffect(() => {
    if (loadedConfig) {
      setForm(loadedConfig);
    }
  }, [loadedConfig]);

  useEffect(() => {
    if (greetingTemplate) {
      setGreetingBody(greetingTemplate.body);
      setGreetingZenviaId(greetingTemplate.zenvia_template_id || "");
    } else {
      setGreetingBody(defaultGreetingBody);
      setGreetingZenviaId("");
    }
  }, [greetingTemplate, defaultGreetingBody]);

  const saveAllMutation = useMutation({
    mutationFn: async () => {
      // 1. Salva as perguntas e mensagens de encerramento
      const res = await saveConfigFn({ data: { ...form, audience } });

      // 2. Garante e atualiza a saudação inicial diretamente (sem precisar abrir modal separado)
      let greetingId = greetingTemplate?.id;
      if (!greetingId) {
        const ensured = await ensureGreetingFn({ data: { audience } });
        greetingId = ensured.id;
      }

      if (greetingId) {
        await updateTplFn({
          data: {
            id: greetingId,
            name: greetingTemplate?.name || defaultGreetingName,
            body: greetingBody.trim() || defaultGreetingBody,
            type: isSupplier ? "fornecedor_inicial" : "inicial",
            audienceType: audience,
            isDefault: greetingTemplate?.is_default ?? isSupplier,
            active: true,
            zenviaTemplateId: greetingZenviaId.trim() || null,
          },
        });
      }

      return res;
    },
    onSuccess: (res) => {
      setForm(res.config);
      toast.success(
        isSupplier
          ? "Pesquisa NPS Fornecedor salva com sucesso!"
          : "Pesquisa NPS Cliente salva com sucesso!",
      );
      qc.invalidateQueries({ queryKey: ["survey-sequence-config", audience] });
      qc.invalidateQueries({ queryKey: ["templates-list"] });
      qc.invalidateQueries({ queryKey: ["dashboard-metrics"] });
    },
    onError: (err: unknown) => {
      const msg = err instanceof Error ? err.message : "Erro ao salvar pesquisa.";
      toast.error(msg);
    },
  });

  const updateQuestionField = (index: number, field: "label" | "text", value: string) => {
    setForm((prev) => ({
      ...prev,
      questions: prev.questions.map((q, i) => (i === index ? { ...q, [field]: value } : q)),
    }));
  };

  const handleQuestionCountChange = (rawCount: string) => {
    const nextCount = Math.min(
      MAX_SURVEY_QUESTIONS,
      Math.max(MIN_SURVEY_QUESTIONS, Number(rawCount) || MIN_SURVEY_QUESTIONS),
    );
    setForm((prev) => {
      const current = prev.questions;
      if (nextCount === current.length) return prev;
      if (nextCount < current.length) {
        return { ...prev, questions: current.slice(0, nextCount) };
      }
      const nextQuestions = [...current];
      for (let i = current.length; i < nextCount; i += 1) {
        const defaultDef = isSupplier
          ? SUPPLIER_DEFAULT_QUESTIONS[i]
          : SURVEY_QUESTIONS[i];
        nextQuestions.push({
          key: defaultDef?.key ?? `pergunta_${i + 1}`,
          label: "",
          text: "",
        });
      }
      return { ...prev, questions: nextQuestions };
    });
    if (previewIndex >= nextCount) {
      setPreviewIndex(nextCount - 1);
    }
  };

  const handleSelectZenvia = (tplId: string) => {
    setGreetingZenviaId(tplId);
    const found = zenviaTemplates.find((t) => t.id === tplId);
    if (found?.text) {
      setGreetingBody(found.text);
    }
  };

  const handleRestoreDefaults = () => {
    if (
      confirm(
        "Restaurar os textos padrão da saudação, das perguntas e do encerramento? (Clique em Salvar para aplicar.)",
      )
    ) {
      setForm(defaultConfig);
      setGreetingBody(defaultGreetingBody);
      toast.info("Textos padrão restaurados. Clique em Salvar tudo para gravar.");
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const invalidIdx = form.questions.findIndex(
      (q) => !q.label.trim() || !q.text.trim(),
    );
    if (invalidIdx !== -1) {
      setSubTab("perguntas");
      setPreviewIndex(invalidIdx);
      toast.error(
        `Preencha o "Nome no painel" e a "Pergunta enviada no WhatsApp" da Pergunta ${invalidIdx + 1} antes de salvar.`,
      );
      return;
    }
    if (
      !form.scaleHint.trim() ||
      !form.commentRequest.trim() ||
      !form.thanksPositive.trim() ||
      !form.thanksImprove.trim()
    ) {
      setSubTab("encerramento");
      toast.error("Preencha todos os textos da aba Escala e Encerramento antes de salvar.");
      return;
    }
    saveAllMutation.mutate();
  };

  if (isLoading) {
    return (
      <div className="flex flex-col items-center justify-center min-h-[240px] gap-3">
        <Loader2 className="size-7 animate-spin text-primary" />
        <p className="text-sm text-muted-foreground">Carregando pesquisa de 6 perguntas...</p>
      </div>
    );
  }

  const previewText =
    subTab === "saudacao"
      ? renderGreetingSample(greetingBody)
      : subTab === "perguntas"
        ? formatSequenceQuestionMessage(previewIndex + 1, form)
        : form.commentRequest;

  const previewBadgeLabel =
    subTab === "saudacao"
      ? "Saudação inicial"
      : subTab === "perguntas"
        ? `Pergunta ${previewIndex + 1} de ${form.questions.length}`
        : "Pedido de comentário";

  return (
    <form onSubmit={handleSubmit} className="space-y-5">
      {/* Barra superior única: 3 passos na ordem real da conversa + botão único de salvar */}
      <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-3">
        <Tabs
          value={subTab}
          onValueChange={(v) => setSubTab(v as "saudacao" | "perguntas" | "encerramento")}
        >
          <TabsList className="h-9">
            <TabsTrigger value="saudacao" className="text-xs">
              1. Saudação
            </TabsTrigger>
            <TabsTrigger value="perguntas" className="text-xs">
              2. Perguntas ({form.questions.length})
            </TabsTrigger>
            <TabsTrigger value="encerramento" className="text-xs">
              3. Escala e Encerramento
            </TabsTrigger>
          </TabsList>
        </Tabs>

        <div className="flex flex-wrap items-center gap-2">
          {onOpenTestDispatch && (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={onOpenTestDispatch}
              className="h-9 gap-1.5 text-xs font-medium"
            >
              <Send className="size-3.5" />
              Testar no WhatsApp
            </Button>
          )}
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={handleRestoreDefaults}
            className="h-9 gap-1.5 text-xs"
          >
            <RotateCcw className="size-3.5" />
            Restaurar padrão
          </Button>
          <Button
            type="submit"
            size="sm"
            disabled={saveAllMutation.isPending}
            className="h-9 gap-1.5 text-xs font-medium"
          >
            {saveAllMutation.isPending ? (
              <Loader2 className="size-3.5 animate-spin" />
            ) : (
              <Save className="size-3.5" />
            )}
            Salvar tudo
          </Button>
        </div>
      </div>

      {/* Layout consistente 8/4 em todas as sub-abas com prévia lateral única */}
      <div className="grid gap-5 grid-cols-1 xl:grid-cols-12 items-start">
        <div className="xl:col-span-8">
          {/* PASSO 1: SAUDAÇÃO INICIAL (EDITÁVEL INLINE, SEM MODAL) */}
          {subTab === "saudacao" && (
            <Card className="shadow-sm border-border/60">
              <CardHeader className="pb-3 border-b border-border/40">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div>
                    <CardTitle className="text-base font-semibold">
                      Saudação Inicial (Início da Conversa)
                    </CardTitle>
                    <CardDescription className="text-xs mt-0.5">
                      Primeira mensagem enviada ao cliente. É a única que precisa de aprovação na
                      Zenvia/Meta.
                    </CardDescription>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {isZenviaLinked ? (
                      <Badge className="bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border-emerald-500/30 text-[11px]">
                        <CheckCircle2 className="size-3 mr-1" /> Template Zenvia vinculado
                      </Badge>
                    ) : (
                      <Badge
                        variant="outline"
                        className="bg-amber-500/10 text-amber-600 dark:text-amber-400 border-amber-500/30 text-[11px]"
                      >
                        <AlertTriangle className="size-3 mr-1" /> Sem template Zenvia (janela 24h)
                      </Badge>
                    )}

                    {buttonsValidatedForCurrentTemplate ? (
                      <Badge className="bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border-emerald-500/30 text-[11px]">
                        <CheckCircle2 className="size-3 mr-1" /> Botões validados
                      </Badge>
                    ) : (
                      <Badge
                        variant="outline"
                        className="bg-amber-500/10 text-amber-600 dark:text-amber-400 border-amber-500/30 text-[11px]"
                      >
                        <AlertTriangle className="size-3 mr-1" /> Botões precisam de validação
                      </Badge>
                    )}
                  </div>
                </div>
              </CardHeader>
              <CardContent className="pt-4 space-y-4">
                {isZenviaLinked ? (
                  <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-3 text-xs space-y-1">
                    <div className="font-semibold text-emerald-700 dark:text-emerald-300 flex items-center gap-1.5">
                      <CheckCircle2 className="size-3.5 shrink-0" />
                      Template aprovado da Zenvia será enviado como mensagem inicial
                    </div>
                    <p className="text-[11px] text-emerald-700/90 dark:text-emerald-300/90 leading-relaxed">
                      {selectedZenviaTemplate ? (
                        <>
                          Template selecionado: <strong>{selectedZenviaTemplate.name}</strong> (
                          <code className="font-mono">{selectedZenviaTemplate.id}</code>).{" "}
                        </>
                      ) : (
                        <>
                          ID vinculado: <code className="font-mono">{trimmedZenviaId}</code>.{" "}
                        </>
                      )}
                      Quando há um template aprovado vinculado, <strong>ele é a mensagem enviada</strong>{" "}
                      ao cliente via Zenvia. O texto abaixo funciona apenas como{" "}
                      <strong>prévia e configuração de referência das variáveis</strong> — ele{" "}
                      <strong>não</strong> é enviado como uma segunda mensagem.
                    </p>
                  </div>
                ) : (
                  <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-xs space-y-1">
                    <div className="font-semibold text-amber-700 dark:text-amber-300 flex items-center gap-1.5">
                      <Info className="size-3.5 shrink-0" />
                      Modo sem template aprovado (apenas texto livre / janela 24h)
                    </div>
                    <p className="text-[11px] text-amber-700/90 dark:text-amber-300/90 leading-relaxed">
                      Para disparos reais a clientes, vincule abaixo o{" "}
                      <strong>Template Aprovado na Zenvia</strong> com os botões{" "}
                      <strong>COMEÇAR</strong> e <strong>SAIR</strong>.
                    </p>
                  </div>
                )}

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <Label htmlFor="seq-zenvia-id" className="text-xs font-medium">
                      Template Aprovado na Zenvia
                    </Label>
                    {isLoadingZenvia && (
                      <span className="text-[11px] text-muted-foreground flex items-center gap-1">
                        <Loader2 className="size-3 animate-spin" /> Carregando...
                      </span>
                    )}
                  </div>
                  {zenviaTemplates.length > 0 ? (
                    <Select value={greetingZenviaId} onValueChange={handleSelectZenvia}>
                      <SelectTrigger className="h-9 text-xs">
                        <SelectValue placeholder="Selecione o template aprovado na Zenvia" />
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
                  ) : (
                    <Input
                      id="seq-zenvia-id"
                      value={greetingZenviaId}
                      onChange={(e) => setGreetingZenviaId(e.target.value)}
                      placeholder="Cole aqui o ID do template aprovado na Zenvia"
                      className="h-9 text-xs font-mono"
                    />
                  )}
                  <p className="text-[11px] text-muted-foreground">
                    Botões recomendados na Zenvia (Resposta Rápida):{" "}
                    <strong>COMEÇAR</strong> (payload{" "}
                    <code className="font-mono">nps_comecar</code>) e{" "}
                    <strong>SAIR</strong> (payload{" "}
                    <code className="font-mono">nps_sair</code>). Respostas em texto como{" "}
                    <strong>OK</strong> e <strong>SAIR</strong> continuam funcionando.
                  </p>
                </div>

                {/* VALIDAÇÃO DE VARIÁVEIS E BOTÕES DO TEMPLATE ZENVIA */}
                {zenviaValidation && (
                  <div
                    className={`rounded-lg border p-3 text-xs space-y-2 ${
                      zenviaValidation.incompatibleVariables.length > 0
                        ? "border-destructive/40 bg-destructive/10 text-destructive"
                        : "border-border/60 bg-muted/20 text-foreground"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <span className="font-semibold flex items-center gap-1.5">
                        {zenviaValidation.incompatibleVariables.length > 0 ? (
                          <AlertTriangle className="size-3.5 shrink-0" />
                        ) : (
                          <CheckCircle2 className="size-3.5 text-emerald-500 shrink-0" />
                        )}
                        Validação das variáveis enviadas pelo Petruz Conecta
                      </span>
                      <div className="flex flex-wrap items-center gap-1">
                        {(isSupplier
                          ? PETRUZ_SUPPLIER_NPS_TEMPLATE_VARIABLES
                          : PETRUZ_NPS_TEMPLATE_VARIABLES.filter((v) => v !== "nome")
                        ).map((v) => (
                          <Badge
                            key={v}
                            variant="outline"
                            className="text-[10px] font-mono bg-background"
                          >
                            {`{{${v}}}`}
                          </Badge>
                        ))}
                      </div>
                    </div>

                    {zenviaValidation.incompatibleVariables.length > 0 ? (
                      <div className="text-[11px] space-y-1 leading-relaxed">
                        <p>
                          <strong>Incompatibilidade detectada:</strong> o template usa{" "}
                          {zenviaValidation.incompatibleVariables.map((v, idx) => (
                            <span key={v}>
                              {idx > 0 ? ", " : ""}
                              <code className="font-mono bg-background/80 px-1 rounded">
                                {`{{${v}}}`}
                              </code>
                            </span>
                          ))}
                          , mas o Petruz Conecta envia apenas{" "}
                          {isSupplier ? (
                            <>
                              <code className="font-mono">fornecedor</code>,{" "}
                              <code className="font-mono">numero_pedido</code>,{" "}
                              <code className="font-mono">nome_contato</code>,{" "}
                              <code className="font-mono">numero_nf</code> e{" "}
                              <code className="font-mono">data</code>.
                            </>
                          ) : (
                            <>
                              <code className="font-mono">cliente</code>,{" "}
                              <code className="font-mono">numero_nf</code> e{" "}
                              <code className="font-mono">data</code>.
                            </>
                          )}
                        </p>
                        {zenviaValidation.hasPositionalVariables && (
                          <p>
                            Variáveis numéricas (<code className="font-mono">{`{{1}}`}</code>,{" "}
                            <code className="font-mono">{`{{2}}`}</code>) não são preenchidas
                            automaticamente: cadastre o template na Zenvia com nomes exatos como{" "}
                            <code className="font-mono">{`{{cliente}}`}</code> e{" "}
                            <code className="font-mono">{`{{numero_nf}}`}</code>.
                          </p>
                        )}
                      </div>
                    ) : (
                      <p className="text-[11px] text-muted-foreground">
                        {zenviaValidation.usedVariables.length > 0
                          ? `Todas as variáveis do template (${zenviaValidation.usedVariables.map((v) => `{{${v}}}`).join(", ")}) são enviadas corretamente pelo Petruz Conecta.`
                          : "O template não utiliza variáveis dinâmicas."}
                      </p>
                    )}

                    {selectedZenviaTemplate && (
                      <div className="pt-1.5 border-t border-border/40 flex flex-wrap items-center justify-between gap-2 text-[11px]">
                        <span className="text-muted-foreground">
                          {selectedZenviaTemplate.buttons.length > 0 ? (
                            <>
                              Botões detectados no template:{" "}
                              <strong>
                                {selectedZenviaTemplate.buttons.map((b) => b.text).join(" · ")}
                              </strong>
                            </>
                          ) : (
                            "Nenhum botão de resposta rápida retornado pela API neste template."
                          )}
                        </span>
                        {!buttonsValidatedForCurrentTemplate && onOpenTestDispatch && (
                          <button
                            type="button"
                            onClick={onOpenTestDispatch}
                            className="text-primary font-medium hover:underline cursor-pointer"
                          >
                            Validar botões no Disparo de Teste →
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                )}

                <div className="space-y-1.5">
                  <Label htmlFor="seq-greeting-body" className="text-xs font-medium">
                    {isZenviaLinked
                      ? "Prévia e Referência das Variáveis (não é enviada como 2ª mensagem)"
                      : "Texto da Saudação"}
                  </Label>
                  <textarea
                    id="seq-greeting-body"
                    value={greetingBody}
                    onChange={(e) => setGreetingBody(e.target.value)}
                    rows={6}
                    required
                    className="w-full rounded-md border border-input bg-background px-3 py-2.5 text-xs leading-relaxed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  />
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-[11px] text-muted-foreground mr-1">Inserir dado:</span>
                    {(isSupplier
                      ? ["{{nome_contato}}", "{{fornecedor}}", "{{numero_pedido}}", "{{data}}"]
                      : ["{{cliente}}", "{{numero_nf}}", "{{data}}"]
                    ).map((v) => (
                      <button
                        key={v}
                        type="button"
                        onClick={() =>
                          setGreetingBody((prev) =>
                            prev.endsWith(" ") || prev.length === 0 ? `${prev}${v}` : `${prev} ${v}`,
                          )
                        }
                        className="px-2 py-0.5 rounded text-[11px] font-mono border bg-muted/50 text-foreground border-border hover:bg-muted cursor-pointer"
                      >
                        + {v}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="flex items-center justify-between rounded-lg border border-border/60 bg-muted/20 px-3.5 py-2.5">
                  <span className="text-xs text-muted-foreground">
                    Depois que o cliente tocar em <strong>Começar</strong> (ou responder{" "}
                    <strong>OK</strong> / <strong>sim</strong>), o sistema envia as{" "}
                    {form.questions.length}{" "}
                    {form.questions.length === 1 ? "pergunta" : "perguntas"} em sequência.
                  </span>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => setSubTab("perguntas")}
                    className="h-7 text-xs shrink-0 ml-3"
                  >
                    Editar perguntas ({form.questions.length}) →
                  </Button>
                </div>
              </CardContent>
            </Card>
          )}

          {/* PASSO 2: PERGUNTAS CONFIGURÁVEIS (1 A 10) */}
          {subTab === "perguntas" && (
            <Card className="shadow-sm border-border/60">
              <CardHeader className="pb-3 border-b border-border/40 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                <div>
                  <CardTitle className="text-base font-semibold">
                    Perguntas da Pesquisa ({form.questions.length} de {MAX_SURVEY_QUESTIONS} • Notas de 1 a 10)
                  </CardTitle>
                  <CardDescription className="text-xs">
                    Escolha de 1 a 10 perguntas enviadas uma por vez após o cliente tocar em Começar.
                  </CardDescription>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <Label htmlFor="seq-question-count" className="text-xs font-medium whitespace-nowrap">
                    Quantidade:
                  </Label>
                  <Select
                    value={String(form.questions.length)}
                    onValueChange={handleQuestionCountChange}
                  >
                    <SelectTrigger id="seq-question-count" className="h-8 w-[125px] text-xs bg-background">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {Array.from({ length: MAX_SURVEY_QUESTIONS }, (_, i) => i + 1).map((n) => (
                        <SelectItem key={n} value={String(n)} className="text-xs">
                          {n} {n === 1 ? "pergunta" : "perguntas"}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </CardHeader>
              <CardContent className="p-0 divide-y divide-border/50">
                {form.questions.map((q, idx) => {
                  const isSelected = previewIndex === idx;
                  return (
                    <div
                      key={q.key}
                      onClick={() => setPreviewIndex(idx)}
                      className={`p-4 transition-colors ${
                        isSelected ? "bg-primary/5" : "hover:bg-muted/20"
                      }`}
                    >
                      <div className="flex items-start gap-3">
                        <span
                          className={`mt-1 flex size-6 shrink-0 items-center justify-center rounded-full text-xs font-bold ${
                            isSelected
                              ? "bg-primary text-primary-foreground"
                              : "bg-muted text-muted-foreground"
                          }`}
                        >
                          {idx + 1}
                        </span>

                        <div className="flex-1 grid gap-3 sm:grid-cols-12">
                          <div className="sm:col-span-4 space-y-1">
                            <Label
                              htmlFor={`seq-label-${q.key}`}
                              className="text-[11px] text-muted-foreground"
                            >
                              Nome no painel
                            </Label>
                            <Input
                              id={`seq-label-${q.key}`}
                              value={q.label}
                              onFocus={() => setPreviewIndex(idx)}
                              onChange={(e) => updateQuestionField(idx, "label", e.target.value)}
                              maxLength={80}
                              required
                              className="h-9 bg-background text-xs font-medium"
                            />
                          </div>

                          <div className="sm:col-span-8 space-y-1">
                            <Label
                              htmlFor={`seq-text-${q.key}`}
                              className="text-[11px] text-muted-foreground"
                            >
                              Pergunta enviada no WhatsApp
                            </Label>
                            <textarea
                              id={`seq-text-${q.key}`}
                              value={q.text}
                              onFocus={() => setPreviewIndex(idx)}
                              onChange={(e) => updateQuestionField(idx, "text", e.target.value)}
                              maxLength={500}
                              required
                              rows={2}
                              className="w-full rounded-md border border-input bg-background px-3 py-2 text-xs leading-relaxed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                            />
                          </div>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </CardContent>
            </Card>
          )}

          {/* PASSO 3: ESCALA E ENCERRAMENTO */}
          {subTab === "encerramento" && (
            <Card className="shadow-sm border-border/60">
              <CardHeader className="pb-3 border-b border-border/40">
                <CardTitle className="text-base font-semibold">
                  Escala, Comentário e Mensagens Finais
                </CardTitle>
                <CardDescription className="text-xs">
                  Textos de apoio exibidos abaixo de cada pergunta e no fechamento da conversa.
                </CardDescription>
              </CardHeader>
              <CardContent className="pt-4 grid gap-4 grid-cols-1 md:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="seq-scale-hint" className="text-xs font-medium">
                    Orientação da escala (rodapé das perguntas)
                  </Label>
                  <textarea
                    id="seq-scale-hint"
                    value={form.scaleHint}
                    onChange={(e) => setForm((prev) => ({ ...prev, scaleHint: e.target.value }))}
                    maxLength={400}
                    required
                    rows={3}
                    className="w-full rounded-md border border-input bg-background px-3 py-2 text-xs leading-relaxed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  />
                </div>

                <div className="space-y-1.5">
                  <Label htmlFor="seq-comment-req" className="text-xs font-medium">
                    Pedido de comentário (se houver nota de 1 a 6)
                  </Label>
                  <textarea
                    id="seq-comment-req"
                    value={form.commentRequest}
                    onChange={(e) =>
                      setForm((prev) => ({ ...prev, commentRequest: e.target.value }))
                    }
                    maxLength={800}
                    required
                    rows={3}
                    className="w-full rounded-md border border-input bg-background px-3 py-2 text-xs leading-relaxed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  />
                </div>

                <div className="space-y-1.5">
                  <Label htmlFor="seq-thanks-pos" className="text-xs font-medium">
                    Agradecimento (todas as notas de 7 a 10)
                  </Label>
                  <textarea
                    id="seq-thanks-pos"
                    value={form.thanksPositive}
                    onChange={(e) =>
                      setForm((prev) => ({ ...prev, thanksPositive: e.target.value }))
                    }
                    maxLength={800}
                    required
                    rows={3}
                    className="w-full rounded-md border border-input bg-background px-3 py-2 text-xs leading-relaxed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  />
                </div>

                <div className="space-y-1.5">
                  <Label htmlFor="seq-thanks-imp" className="text-xs font-medium">
                    Agradecimento após comentário
                  </Label>
                  <textarea
                    id="seq-thanks-imp"
                    value={form.thanksImprove}
                    onChange={(e) =>
                      setForm((prev) => ({ ...prev, thanksImprove: e.target.value }))
                    }
                    maxLength={800}
                    required
                    rows={3}
                    className="w-full rounded-md border border-input bg-background px-3 py-2 text-xs leading-relaxed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  />
                </div>
              </CardContent>
            </Card>
          )}
        </div>

        {/* PRÉVIA ÚNICA LATERAL DO WHATSAPP */}
        <Card className="xl:col-span-4 shadow-sm border-border/60 xl:sticky xl:top-4">
          <CardHeader className="pb-3 border-b border-border/40">
            <div className="flex items-center justify-between gap-2">
              <CardTitle className="text-sm font-semibold flex items-center gap-1.5">
                <Smartphone className="size-4 text-emerald-500" />
                Prévia no WhatsApp
              </CardTitle>
              <Badge variant="outline" className="text-[11px]">
                {previewBadgeLabel}
              </Badge>
            </div>
          </CardHeader>
          <CardContent className="pt-4 space-y-3">
            <div className="rounded-lg border border-emerald-500/25 bg-emerald-500/5 p-3.5 text-xs whitespace-pre-wrap leading-relaxed text-foreground">
              {previewText}
            </div>

            {subTab === "perguntas" && (
              <div className="flex items-center justify-between gap-1 pt-1">
                {form.questions.map((q, idx) => (
                  <button
                    key={q.key}
                    type="button"
                    onClick={() => setPreviewIndex(idx)}
                    className={`flex-1 h-7 rounded text-xs font-medium border transition-colors cursor-pointer ${
                      previewIndex === idx
                        ? "bg-primary text-primary-foreground border-primary"
                        : "bg-muted/40 text-muted-foreground border-border hover:text-foreground"
                    }`}
                  >
                    {idx + 1}
                  </button>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      </div>
    </form>
  );
}
