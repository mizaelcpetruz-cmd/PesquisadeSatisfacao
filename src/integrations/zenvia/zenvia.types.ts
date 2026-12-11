export interface SendWhatsAppTextOptions {
  to: string;
  text: string;
}

export interface SendWhatsAppButtonsOptions {
  to: string;
  body: string;
  buttons: Array<{ id: string; title: string }>;
  footer?: string;
}

export interface SendWhatsAppTemplateOptions {
  to: string;
  templateId: string;
  fields: Record<string, string | number | null | undefined>;
}

export interface ZenviaResponse {
  id?: string;
  code?: string;
  message?: string;
}

export interface ZenviaTemplateButton {
  type: string;
  text: string;
  payload?: string;
}

export interface ZenviaApprovedTemplate {
  id: string;
  name: string;
  text: string;
  fields: string[];
  buttons: ZenviaTemplateButton[];
}

export interface ZenviaWebhookButtonPayload {
  payload?: string;
  text?: string;
  id?: string;
  title?: string;
}

/**
 * Bloco de conteúdo de mensagem recebida no webhook da Zenvia API v2.
 * Documentação oficial (`zenvia-openapi-spec`):
 * - Em cliques de botão de resposta rápida (`QUICK_REPLY`) no WhatsApp, a Zenvia envia
 *   `type: "text"` com `text` (rótulo visível do botão) e `payload` (identificador opcional).
 * - O array `contents` também pode conter blocos `type: "json"` com `payload` objeto (metadados do visitante),
 *   que devem ser ignorados ao extrair a resposta do usuário.
 */
export interface ZenviaWebhookMessageContent {
  type?: string;
  text?: string;
  payload?: string | Record<string, unknown>;
  id?: string;
  title?: string;
  button?: ZenviaWebhookButtonPayload;
  reply?: ZenviaWebhookButtonPayload;
}

export interface ZenviaWebhookMessage {
  id?: string;
  from?: string;
  to?: string;
  direction?: "IN" | "OUT" | string;
  channel?: string;
  contents?: ZenviaWebhookMessageContent[];
}

export interface ZenviaWebhookMessageStatus {
  timestamp?: string;
  code?: string;
  status?: string;
  description?: string;
}

export interface ZenviaWebhookEventPayload {
  id?: string;
  timestamp?: string;
  type?: "MESSAGE" | "MESSAGE_STATUS" | string;
  subscriptionId?: string;
  channel?: string;
  direction?: "IN" | "OUT" | string;
  from?: string;
  to?: string;
  messageId?: string;
  message?: ZenviaWebhookMessage;
  event?: {
    message?: ZenviaWebhookMessage;
  };
  contents?: ZenviaWebhookMessageContent[];
  messageStatus?: ZenviaWebhookMessageStatus;
}
