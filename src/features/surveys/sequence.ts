/**
 * Pesquisa de satisfação em sequência: saudação -> 6 perguntas (1 a 10) -> comentário, se houver nota baixa.
 *
 * `survey_step` em `surveys`: 0 = saudação enviada, 1 a 6 = aguardando a resposta da pergunta N,
 * 7 = aguardando comentário, 8 = encerrada.
 */
export interface SurveyQuestionItem {
  key: string;
  label: string;
  text: string;
}

export interface SurveySequenceConfig {
  questions: SurveyQuestionItem[];
  scaleHint: string;
  commentRequest: string;
  thanksPositive: string;
  thanksImprove: string;
}

export const SURVEY_QUESTIONS = [
  {
    key: "produto",
    label: "Qualidade do produto",
    text: "Como você avalia a qualidade dos produtos recebidos?",
  },
  {
    key: "entrega",
    label: "Prazo de entrega",
    text: "Como você avalia o prazo de entrega em relação ao combinado?",
  },
  {
    key: "recebimento",
    label: "Condições de recebimento",
    text: "Como você avalia as condições em que os produtos chegaram, incluindo embalagem e conservação?",
  },
  {
    key: "atendimento",
    label: "Atendimento comercial",
    text: "Como você avalia o atendimento da nossa equipe comercial?",
  },
  {
    key: "faturamento",
    label: "Faturamento e documentos",
    text: "Como você avalia a clareza e a precisão da nota fiscal e dos documentos do pedido?",
  },
  {
    key: "pagamento",
    label: "Condições de pagamento",
    text: "Como você avalia as condições de pagamento?",
  },
] as const;

export const DEFAULT_SEQUENCE_GREETING_ID = "00000000-0000-0000-0000-000000000006";
export const DEFAULT_SEQUENCE_GREETING_NAME =
  "[6 PERGUNTAS] Saudação da Pesquisa de Satisfação";
export const DEFAULT_SUPPLIER_GREETING_ID = "00000000-0000-0000-0000-000000000007";
export const DEFAULT_SUPPLIER_GREETING_NAME =
  "[FORNECEDOR] [6 PERGUNTAS] Saudação NPS Fornecedor";
export const SEQUENCE_START_BUTTON_LABEL = "Começar";
export const SEQUENCE_START_BUTTON_PAYLOAD = "nps_comecar";
export const DEFAULT_SEQUENCE_GREETING_BODY =
  "Olá, {{cliente}}! Obrigado por comprar com a Petruz. Queremos saber como foi sua experiência com o pedido da NF {{numero_nf}}.\n\nSão 6 perguntas rápidas. Responda cada uma com uma nota de 1 (muito insatisfeito) a 10 (muito satisfeito).\n\nToque no botão Começar para iniciar ou responda SAIR para não receber novas pesquisas.";
export const DEFAULT_SUPPLIER_GREETING_BODY =
  "Olá, {{nome_contato}}! Obrigado pela parceria com a Petruz no pedido de compra {{numero_pedido}}.\n\nSão perguntas rápidas. Responda cada uma com uma nota de 1 (muito insatisfeito) a 10 (muito satisfeito).\n\nToque no botão Começar para iniciar ou responda SAIR para não receber novas pesquisas.";

export const SUPPLIER_DEFAULT_QUESTIONS = [
  {
    key: "atendimento_compras",
    label: "Atendimento de compras",
    text: "Como você avalia o atendimento e a comunicação da nossa equipe de compras?",
  },
  {
    key: "clareza_pedido",
    label: "Clareza do pedido",
    text: "Como você avalia a clareza das especificações e informações do pedido de compra?",
  },
  {
    key: "recebimento_descarga",
    label: "Recebimento e descarga",
    text: "Como você avalia a agilidade e organização no recebimento / descarga?",
  },
  {
    key: "prazo_pagamento",
    label: "Pagamento e faturamento",
    text: "Como você avalia a pontualidade e clareza nos processos de pagamento?",
  },
  {
    key: "parceria_comercial",
    label: "Parceria comercial",
    text: "De forma geral, o quanto você recomendaria a Petruz como parceira comercial?",
  },
] as const;

const SCALE_HINT =
  "Responda de 1 (muito insatisfeito) a 10 (muito satisfeito), ou 0 se não se aplica.";
export const COMMENT_YES_BUTTON_ID = "comment_yes";
export const COMMENT_NO_BUTTON_ID = "comment_no";
export const COMMENT_REPLY_BUTTONS: Array<{ id: string; title: string }> = [
  { id: COMMENT_YES_BUTTON_ID, title: "Sim" },
  { id: COMMENT_NO_BUTTON_ID, title: "Não" },
];
export const COMMENT_PROMPT_REPLY = "Pode digitar seu comentário abaixo, por favor:";
const COMMENT_REQUEST =
  "Obrigado pelas respostas! Você pode nos contar brevemente o que aconteceu ou o que podemos melhorar?\n\nToque em Sim para comentar ou em Não para encerrar.";
const THANKS_POSITIVE =
  "Muito obrigado por avaliar sua experiência com a Petruz! Sua opinião nos ajuda a melhorar a cada pedido. Conte sempre conosco!";
const THANKS_IMPROVE =
  "Agradecemos por nos contar sobre sua experiência. Sua resposta será analisada pela equipe responsável e, se necessário, entraremos em contato.";

export const DEFAULT_SURVEY_SEQUENCE_CONFIG: SurveySequenceConfig = {
  questions: SURVEY_QUESTIONS.map((q) => ({ key: q.key, label: q.label, text: q.text })),
  scaleHint: SCALE_HINT,
  commentRequest: COMMENT_REQUEST,
  thanksPositive: THANKS_POSITIVE,
  thanksImprove: THANKS_IMPROVE,
};

export const DEFAULT_SUPPLIER_SURVEY_SEQUENCE_CONFIG: SurveySequenceConfig = {
  questions: SUPPLIER_DEFAULT_QUESTIONS.map((q) => ({ key: q.key, label: q.label, text: q.text })),
  scaleHint: SCALE_HINT,
  commentRequest: COMMENT_REQUEST,
  thanksPositive: THANKS_POSITIVE,
  thanksImprove: THANKS_IMPROVE,
};

export const MIN_SURVEY_QUESTIONS = 1;
export const MAX_SURVEY_QUESTIONS = 10;

export const COMMENT_STEP = SURVEY_QUESTIONS.length + 1;
export const DONE_STEP = COMMENT_STEP + 1;

export function getCommentStep(
  config: SurveySequenceConfig = DEFAULT_SURVEY_SEQUENCE_CONFIG,
): number {
  return config.questions.length + 1;
}

export function getDoneStep(
  config: SurveySequenceConfig = DEFAULT_SURVEY_SEQUENCE_CONFIG,
): number {
  return config.questions.length + 2;
}
const LOW_SCORE_MAX = 6;
/** Evita conversa infinita: tenta até 3 vezes após resposta fora do esperado antes de encerrar. */
const MAX_INVALID_REPLIES = 3;

/** Nota de 1 a 10, ou null quando o cliente respondeu 0 (não se aplica). */
export type SurveyAnswers = Record<string, number | null>;

export interface SurveyMove {
  step: number;
  answers: SurveyAnswers;
  reply: string;
  replyButtons?: Array<{ id: string; title: string }>;
  comment?: string;
  finished?: boolean;
}

/**
 * Normaliza uma configuração customizada da sequência de 6 perguntas garantindo sempre
 * as 6 chaves fixas e fallback para os textos padrão quando algum campo estiver ausente.
 */
export function normalizeSurveySequenceConfig(raw: unknown): SurveySequenceConfig {
  const input = (raw && typeof raw === "object" ? raw : {}) as Partial<SurveySequenceConfig>;
  const rawQuestions = Array.isArray(input.questions) ? input.questions : [];

  const questions: SurveyQuestionItem[] =
    rawQuestions.length > 0
      ? rawQuestions.slice(0, MAX_SURVEY_QUESTIONS).map((item, idx) => {
          const def = SURVEY_QUESTIONS[idx];
          const rawKey =
            item && typeof item === "object" && typeof item.key === "string" && item.key.trim()
              ? item.key.trim()
              : def?.key ?? `pergunta_${idx + 1}`;
          const label =
            item && typeof item === "object" && typeof item.label === "string" && item.label.trim()
              ? item.label.trim()
              : def?.label ?? `Pergunta ${idx + 1}`;
          const text =
            item && typeof item === "object" && typeof item.text === "string" && item.text.trim()
              ? item.text.trim()
              : def?.text ?? `Como você avalia o item ${idx + 1}?`;
          return { key: rawKey, label, text };
        })
      : SURVEY_QUESTIONS.map((def) => ({
          key: def.key,
          label: def.label,
          text: def.text,
        }));

  return {
    questions,
    scaleHint:
      typeof input.scaleHint === "string" && input.scaleHint.trim()
        ? input.scaleHint.trim()
        : SCALE_HINT,
    commentRequest:
      typeof input.commentRequest === "string" && input.commentRequest.trim()
        ? input.commentRequest.trim()
        : COMMENT_REQUEST,
    thanksPositive:
      typeof input.thanksPositive === "string" && input.thanksPositive.trim()
        ? input.thanksPositive.trim()
        : THANKS_POSITIVE,
    thanksImprove:
      typeof input.thanksImprove === "string" && input.thanksImprove.trim()
        ? input.thanksImprove.trim()
        : THANKS_IMPROVE,
  };
}

/**
 * Extrai a configuração salva de `app_settings` (preferindo a coluna nativa `survey_sequence_config`
 * e usando fallback em `custom_subgroups[__meta="survey_sequence_config"]` caso a coluna ainda não exista).
 */
export function extractSurveySequenceConfig(
  rawSettingsRow: Record<string, unknown> | null | undefined,
  audience: "customer" | "supplier" = "customer",
): SurveySequenceConfig {
  const fallback =
    audience === "supplier"
      ? DEFAULT_SUPPLIER_SURVEY_SEQUENCE_CONFIG
      : DEFAULT_SURVEY_SEQUENCE_CONFIG;
  if (!rawSettingsRow) return fallback;

  if (audience === "customer") {
    if (
      rawSettingsRow.survey_sequence_config &&
      typeof rawSettingsRow.survey_sequence_config === "object"
    ) {
      return normalizeSurveySequenceConfig(rawSettingsRow.survey_sequence_config);
    }
  }

  const metaKey =
    audience === "supplier" ? "supplier_survey_sequence_config" : "survey_sequence_config";
  const rawCustom = Array.isArray(rawSettingsRow.custom_subgroups)
    ? (rawSettingsRow.custom_subgroups as Array<Record<string, unknown>>)
    : [];
  const metaEntry = rawCustom.find((item) => item?.__meta === metaKey);
  if (metaEntry) {
    return normalizeSurveySequenceConfig(metaEntry);
  }

  return fallback;
}

/** Os modelos de saudação desta pesquisa são identificados pelo nome, como os de relacionamento. */
export function isSequenceTemplate(name?: string | null): boolean {
  return /\[6 PERGUNTAS\]/i.test(name || "");
}

export function formatSequenceQuestionMessage(
  step: number,
  config: SurveySequenceConfig = DEFAULT_SURVEY_SEQUENCE_CONFIG,
): string {
  const question = config.questions[step - 1] ?? SURVEY_QUESTIONS[step - 1];
  return `*Pergunta ${step} de ${config.questions.length}*\n${question.text}\n\n${config.scaleHint}`;
}

function normalize(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
}

/** Só aceita respostas curtas com um único número, como "9", "nota 9" ou "9/10". */
export function parseSequenceScore(text: string): number | null {
  const match = text.trim().match(/^[^\d-]{0,12}(10|\d)(?:\s*\/\s*10)?\D{0,12}$/);
  return match ? Number(match[1]) : null;
}

export function isSequenceStartButtonPayload(payload?: string | null): boolean {
  if (!payload) return false;
  const clean = normalize(payload).replace(/\s+/g, "_");
  return /^(?:nps[_-]?)?(?:comecar|iniciar|start|ok)(?:[_-]?(?:pesquisa|survey|nps))?$/.test(clean);
}

function wantsToStart(text: string, buttonPayload?: string | null): boolean {
  if (isSequenceStartButtonPayload(buttonPayload)) return true;
  const clean = normalize(text);
  if (!clean || clean.length > 30) return false;
  return (
    parseSequenceScore(clean) !== null ||
    /^(ok|okay|sim|s|claro|vamos|pode|comecar|iniciar|bora|blz|beleza)\b/.test(clean) ||
    clean.startsWith("👍")
  );
}

/**
 * No comentário, frases como "tive que cancelar" ou "não quero comentar" não são pedido de
 * descadastro. Só vale o comando curto ou um pedido claro de não receber mensagens.
 */
export function isClearOptOut(text: string): boolean {
  const clean = normalize(text);
  if (/\bcomentar\b|^nao quero\W*$/.test(clean)) return false;
  return (
    clean.split(/\s+/).length <= 2 ||
    /descadastr|desinscrev|pare de enviar|nao (envie|mande|mandar)|nao quero (mais )?receber|(sair|parar) (da|das|de|com)\b.*(pesquisa|lista|mensage)/.test(
      clean,
    )
  );
}

/** Decide o próximo passo da conversa. Retorna null quando não há nada a responder. */
export function nextSurveyMove(
  state: { step: number; answers: SurveyAnswers },
  text: string,
  config: SurveySequenceConfig = DEFAULT_SURVEY_SEQUENCE_CONFIG,
  buttonPayload?: string | null,
): SurveyMove | null {
  const { step, answers } = state;
  const questions = config.questions;
  const commentStep = getCommentStep(config);
  const doneStep = getDoneStep(config);

  if (step === 0) {
    return wantsToStart(text, buttonPayload)
      ? { step: 1, answers: {}, reply: formatSequenceQuestionMessage(1, config) }
      : null;
  }

  if (step <= questions.length) {
    const score = parseSequenceScore(text);
    if (score === null) {
      const invalid = (answers._invalid ?? 0) + 1;
      if (invalid > MAX_INVALID_REPLIES) {
        const cleanedAnswers = { ...answers };
        delete cleanedAnswers._invalid;
        return {
          step: doneStep,
          answers: cleanedAnswers,
          reply:
            "Não conseguimos identificar uma resposta válida após 3 tentativas. Estamos encerrando este atendimento. Caso precise de ajuda, entre em contato pelos nossos canais oficiais. Obrigado!",
          finished: true,
        };
      }
      const hasDigit = /\d/.test(text);
      const hint = hasDigit
        ? `Não entendi sua resposta (informe um número de 1 a 10, ou 0 se não se aplica). Tentativa ${invalid} de ${MAX_INVALID_REPLIES}.`
        : `Não entendi sua resposta. Tentativa ${invalid} de ${MAX_INVALID_REPLIES}.`;
      return {
        step,
        answers: { ...answers, _invalid: invalid },
        reply: `${hint}\n\n${formatSequenceQuestionMessage(step, config)}`,
      };
    }

    const updated: SurveyAnswers = {
      ...answers,
      [questions[step - 1].key]: score === 0 ? null : score,
    };
    delete updated._invalid;

    if (step < questions.length) {
      return {
        step: step + 1,
        answers: updated,
        reply: formatSequenceQuestionMessage(step + 1, config),
      };
    }
    const hasLowScore = scoredAnswers(updated, config).some((a) => a.score <= LOW_SCORE_MAX);
    return hasLowScore
      ? {
          step: commentStep,
          answers: updated,
          reply: config.commentRequest,
          replyButtons: COMMENT_REPLY_BUTTONS,
          finished: true,
        }
      : { step: doneStep, answers: updated, reply: config.thanksPositive, finished: true };
  }

  if (step === commentStep && (text.trim() || buttonPayload?.trim())) {
    const cleanText = normalize(text);
    const cleanPayload = normalize(buttonPayload || "");

    const wantsToComment =
      cleanPayload === COMMENT_YES_BUTTON_ID || /^(sim|s)$/i.test(cleanText);
    if (wantsToComment) {
      return {
        step: commentStep,
        answers,
        reply: COMMENT_PROMPT_REPLY,
      };
    }

    const declined =
      cleanPayload === COMMENT_NO_BUTTON_ID ||
      /^(nao|n|nao comentar|prefiro nao comentar)$/.test(cleanText) ||
      /nao (quero )?comentar|^nao quero\W*$/.test(cleanText);
    return {
      step: doneStep,
      answers,
      reply: config.thanksImprove,
      comment: declined ? undefined : text.trim(),
    };
  }

  return null;
}

/** Perguntas que receberam nota. Ignora as não respondidas e as marcadas como "não se aplica". */
export function scoredAnswers(
  answers: SurveyAnswers | null | undefined,
  config: SurveySequenceConfig = DEFAULT_SURVEY_SEQUENCE_CONFIG,
): Array<{ key: string; label: string; score: number }> {
  return config.questions.flatMap((q) => {
    const score = answers?.[q.key];
    return typeof score === "number" ? [{ key: q.key, label: q.label, score }] : [];
  });
}

export function averageScore(scores: number[]): number | null {
  if (scores.length === 0) return null;
  return Math.round((scores.reduce((sum, n) => sum + n, 0) / scores.length) * 10) / 10;
}

/** Todas as perguntas configuradas foram respondidas. */
export function isSequenceFinished(
  answers: SurveyAnswers | null | undefined,
  config: SurveySequenceConfig = DEFAULT_SURVEY_SEQUENCE_CONFIG,
): boolean {
  const questions = config.questions.length > 0 ? config.questions : SURVEY_QUESTIONS;
  return questions.every((q) => answers?.[q.key] !== undefined);
}
