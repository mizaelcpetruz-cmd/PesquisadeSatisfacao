/**
 * Zenvia WhatsApp Messaging Integration (Server-only).
 * Uses Zenvia API v2.
 */
import { getZenviaConfig } from "@/core/config/zenvia.config";
import { generateSurveyToken } from "@/core/security/survey-token";
import type {
  SendWhatsAppTextOptions,
  SendWhatsAppButtonsOptions,
  SendWhatsAppTemplateOptions,
  ZenviaResponse,
} from "./zenvia.types";

async function getValidZenviaEnv() {
  const zenvia = getZenviaConfig();
  if (!zenvia.token || !zenvia.from) {
    throw new Error("Credenciais da API Zenvia WhatsApp não configuradas no servidor.");
  }
  return zenvia;
}

/**
 * Sends a plain-text WhatsApp message via Zenvia API.
 */
export async function sendWhatsAppText(opts: SendWhatsAppTextOptions): Promise<{ id: string }> {
  const env = await getValidZenviaEnv();
  const res = await fetch("https://api.zenvia.com/v2/channels/whatsapp/messages", {
    method: "POST",
    headers: {
      "X-API-TOKEN": env.token,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      from: env.from,
      to: opts.to,
      contents: [{ type: "text", text: opts.text }],
    }),
  });

  const data = (await res.json().catch(() => ({}))) as ZenviaResponse;
  if (!res.ok || !data.id) {
    throw new Error(
      `Zenvia falhou (${res.status}): ${data.code ?? ""} ${data.message ?? JSON.stringify(data)}`,
    );
  }
  return { id: data.id };
}

const GENERIC_CONTACT_ROLES = new Set([
  "REPRESENTANTE",
  "EMPRESARIA",
  "EMPRESARIO",
  "COMPRAS",
  "FINANCEIRO",
  "ADMINISTRATIVO",
  "DIRETORIA",
  "CONTATO",
  "FISCAL",
  "VENDAS",
  "GERENCIA",
  "GERENTE",
  "PROPRIETARIO",
  "PROPRIETARIA",
  "SEM CONTATO",
  "NAO INFORMADO",
  "N/A",
]);

/**
 * Sanitizes contact person name from SAP. If SAP has a generic role instead of a person's name
 * (e.g. 'REPRESENTANTE', 'EMPRESARIA', 'COMPRAS'), fallbacks to the company name (cardName).
 */
export function sanitizeContactName(
  contactName: string | null | undefined,
  cardName: string,
): string {
  if (!contactName) return cardName;
  const trimmed = contactName.trim();
  if (GENERIC_CONTACT_ROLES.has(trimmed.toUpperCase())) {
    return cardName;
  }
  return trimmed;
}

/**
 * Builds standard template variables supported by all templates (text & Zenvia template).
 */
export function sanitizeTemplateParam(value?: string | null): string {
  if (!value) return "";
  return value
    .replace(/[\r\n\t]+/g, " ")
    .replace(/ {2,}/g, " ")
    .trim();
}

export function buildTemplateVariables(data: {
  contactName?: string | null;
  cardName?: string | null;
  docNum?: number | string | null;
  formattedDate?: string | null;
  salespersonName?: string | null;
  surveyId?: string | null;
  baseUrl?: string | null;
  campaignMessage?: string | null;
}): Record<string, string> {
  const cardName = data.cardName || "Cliente";
  const smartName = sanitizeContactName(data.contactName, cardName);
  const sanitizedCampaignMessage = sanitizeTemplateParam(data.campaignMessage);
  const vars: Record<string, string> = {
    nome: smartName,
    nome_cliente: smartName,
    nome_contato: data.contactName?.trim() || smartName,
    cliente: cardName,
    fornecedor: cardName,
    razao_social: cardName,
    contato: data.contactName?.trim() || cardName,
    vendedor: data.salespersonName?.trim() || "Petruz",
    representante: data.salespersonName?.trim() || "Petruz",
    numero_nf: String(data.docNum ?? ""),
    numero_pedido: String(data.docNum ?? ""),
    data: data.formattedDate || "",
    START: "COMEÇAR",
    EXIT: "SAIR",
    ...(sanitizedCampaignMessage ? { mensagem: sanitizedCampaignMessage } : {}),
  };

  if (data.surveyId) {
    const token = generateSurveyToken(data.surveyId);
    vars.id_pedido = data.surveyId;
    vars.token = token;
    if (data.baseUrl) {
      vars.nota_url = `${data.baseUrl}/api/public/nps/responder?pedido=${data.surveyId}&token=${token}&nota=`;
      const trackingUrl = `${data.baseUrl}/api/public/campanha/acesso?id=${data.surveyId}&token=${token}`;
      vars.link_interacao = trackingUrl;
      vars.link_campanha = trackingUrl;
    }
  }

  return vars;
}

/**
 * Replaces {{variable}} in templates safely.
 */
export function renderTemplate(
  template: string,
  vars: Record<string, string | number | null | undefined>,
): string {
  if (!template) return "";
  return template.replace(/\{\{\s*(\w+)\s*\}\}/g, (_, key: string) => {
    const v = vars[key];
    return v == null ? "" : String(v);
  });
}

/**
 * Sends a structured WhatsApp Template via Zenvia API.
 */
export async function sendWhatsAppTemplate(
  opts: SendWhatsAppTemplateOptions,
): Promise<{ id: string }> {
  const env = await getValidZenviaEnv();

  const cleanFields: Record<string, string> = {};
  for (const [key, val] of Object.entries(opts.fields)) {
    if (val != null) {
      cleanFields[key] = String(val);
    }
  }

  const res = await fetch("https://api.zenvia.com/v2/channels/whatsapp/messages", {
    method: "POST",
    headers: {
      "X-API-TOKEN": env.token,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      from: env.from,
      to: opts.to,
      contents: [
        {
          type: "template",
          templateId: opts.templateId,
          fields: cleanFields,
        },
      ],
    }),
  });

  const data = (await res.json().catch(() => ({}))) as ZenviaResponse;
  if (!res.ok || !data.id) {
    throw new Error(
      `Zenvia falhou (${res.status}): ${data.code ?? ""} ${data.message ?? JSON.stringify(data)}`,
    );
  }
  return { id: data.id };
}

/**
 * Sends an interactive WhatsApp Quick-Reply Buttons message via Zenvia API v2 (within 24h window).
 */
export async function sendWhatsAppButtons(
  opts: SendWhatsAppButtonsOptions,
): Promise<{ id: string }> {
  const env = await getValidZenviaEnv();
  const res = await fetch("https://api.zenvia.com/v2/channels/whatsapp/messages", {
    method: "POST",
    headers: {
      "X-API-TOKEN": env.token,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      from: env.from,
      to: opts.to,
      contents: [
        {
          type: "button",
          body: opts.body,
          ...(opts.footer ? { footer: opts.footer } : {}),
          buttons: opts.buttons.map((b) => ({
            id: b.id,
            title: b.title.slice(0, 20),
          })),
        },
      ],
    }),
  });

  const data = (await res.json().catch(() => ({}))) as ZenviaResponse;
  if (!res.ok || !data.id) {
    throw new Error(
      `Zenvia falhou (${res.status}): ${data.code ?? ""} ${data.message ?? JSON.stringify(data)}`,
    );
  }
  return { id: data.id };
}

/**
 * Tests connection with Zenvia API.
 */
export async function testZenviaConnection(
  tokenOverride?: string,
): Promise<{ ok: boolean; message: string }> {
  try {
    const env = getZenviaConfig();
    const token = tokenOverride || env.token;
    if (!token) return { ok: false, message: "Token Zenvia não configurado." };

    const res = await fetch("https://api.zenvia.com/v2/templates", {
      headers: {
        "X-API-TOKEN": token,
      },
    });
    if (!res.ok) {
      return { ok: false, message: `Erro ao conectar Zenvia (${res.status})` };
    }
    return { ok: true, message: "Conexão com Zenvia WhatsApp ativa e comunicando." };
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : String(err) };
  }
}
