import { isSequenceStartButtonPayload } from "@/features/surveys/sequence";
import type { ZenviaTemplateButton } from "@/integrations/zenvia/zenvia.types";

/** Variáveis realmente enviadas pelo Petruz Conecta no disparo da saudação do NPS Cliente. */
export const PETRUZ_NPS_TEMPLATE_VARIABLES = ["nome", "cliente", "numero_nf", "data"] as const;
export type PetruzNpsTemplateVariable = (typeof PETRUZ_NPS_TEMPLATE_VARIABLES)[number];

/** Variáveis realmente enviadas pelo Petruz Conecta no disparo da saudação do NPS Fornecedor. */
export const PETRUZ_SUPPLIER_NPS_TEMPLATE_VARIABLES = [
  "fornecedor",
  "numero_pedido",
  "nome_contato",
  "numero_nf",
  "data",
] as const;

const CUSTOMER_SUPPORTED_SET = new Set<string>(PETRUZ_NPS_TEMPLATE_VARIABLES);
const SUPPLIER_SUPPORTED_SET = new Set<string>(PETRUZ_SUPPLIER_NPS_TEMPLATE_VARIABLES);
/** Variáveis usadas pela Zenvia especificamente para payloads de botões de resposta rápida. */
const BUTTON_PAYLOAD_VARS = new Set<string>(["START", "EXIT"]);

function normalizeText(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
}

/**
 * Extrai nomes de variáveis de um texto de template da Zenvia (suporta `{{nome}}` e `{1}`).
 */
export function extractTemplateVariables(
  text: string,
  declaredFields: string[] = [],
): string[] {
  const vars = new Set<string>();

  for (const field of declaredFields) {
    const clean = field.replace(/[{}]/g, "").trim();
    if (clean) vars.add(clean);
  }

  const doubleMatches = text.matchAll(/\{\{\s*([^}\s]+)\s*\}\}/g);
  for (const m of doubleMatches) {
    if (m[1]) vars.add(m[1].trim());
  }

  const singleMatches = text.matchAll(/(?<!\{)\{\s*([^{}\s]+)\s*\}(?!\})/g);
  for (const m of singleMatches) {
    if (m[1]) vars.add(m[1].trim());
  }

  return Array.from(vars);
}

export interface ZenviaTemplateValidationResult {
  usedVariables: string[];
  supportedVariables: string[];
  incompatibleVariables: string[];
  hasPositionalVariables: boolean;
  missingInLocalPreview: string[];
  hasStartButton: boolean;
  hasOptOutButton: boolean;
  buttons: ZenviaTemplateButton[];
}

/**
 * Valida as variáveis e botões de um template aprovado na Zenvia em relação ao que o Petruz Conecta envia.
 */
export function validateZenviaNpsTemplate(params: {
  zenviaText: string;
  declaredFields?: string[];
  buttons?: ZenviaTemplateButton[];
  localPreviewText?: string;
  audience?: "customer" | "supplier";
}): ZenviaTemplateValidationResult {
  const supportedSet =
    params.audience === "supplier" ? SUPPLIER_SUPPORTED_SET : CUSTOMER_SUPPORTED_SET;
  const usedVariables = extractTemplateVariables(params.zenviaText, params.declaredFields);
  const supportedVariables = usedVariables.filter(
    (v) => supportedSet.has(v) || BUTTON_PAYLOAD_VARS.has(v),
  );
  const incompatibleVariables = usedVariables.filter(
    (v) => !supportedSet.has(v) && !BUTTON_PAYLOAD_VARS.has(v),
  );
  const hasPositionalVariables = incompatibleVariables.some((v) => /^\d+$/.test(v));

  const localVars = new Set(
    params.localPreviewText ? extractTemplateVariables(params.localPreviewText) : [],
  );
  const missingInLocalPreview = supportedVariables.filter((v) => !localVars.has(v));

  const buttons = params.buttons ?? [];
  const hasStartButton = buttons.some((b) => {
    const textNorm = normalizeText(b.text || "");
    return (
      textNorm === "comecar" ||
      textNorm === "ok" ||
      isSequenceStartButtonPayload(b.payload)
    );
  });

  const hasOptOutButton = buttons.some((b) => {
    const textNorm = normalizeText(b.text || "");
    const payloadNorm = normalizeText(b.payload || "").replace(/[_-]+/g, " ");
    return (
      textNorm === "sair" ||
      textNorm.includes("nao receber") ||
      payloadNorm === "sair" ||
      payloadNorm.includes("nps sair") ||
      payloadNorm.includes("opt out")
    );
  });

  return {
    usedVariables,
    supportedVariables,
    incompatibleVariables,
    hasPositionalVariables,
    missingInLocalPreview,
    hasStartButton,
    hasOptOutButton,
    buttons,
  };
}
