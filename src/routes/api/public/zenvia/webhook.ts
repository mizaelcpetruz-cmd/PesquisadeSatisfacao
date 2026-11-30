import { createFileRoute } from "@tanstack/react-router";
import crypto from "crypto";
import { isHighEntropySecret, getSafeBaseUrl } from "@/core/config/env.server";
import { DEFAULT_EMAIL_BODY, renderEmailTemplate, sendEmail } from "@/integrations/email";
import { sendWhatsAppText } from "@/integrations/zenvia/zenvia.server";
import { isOptOutCommand } from "@/core/utils/phone.utils";
import {
  getBusinessPartnerContact,
  updateBusinessPartnerOptOut,
  hasExplicitSurveyConsent,
} from "@/integrations/sap/sap-client.server";
import { readLimitedBody } from "@/core/security/http-safety";
import {
  getNormalizedCategory,
  getTemplateScoreRange,
  isTemplateActive,
} from "@/features/templates/types";

const MAX_RECENT_EVENTS = 5000;
const recentEvents = new Map<string, number>();

function isMemoryReplay(key: string): boolean {
  const now = Date.now();
  const existingTs = recentEvents.get(key);
  if (existingTs !== undefined) {
    if (now - existingTs <= 300_000) return true;
    recentEvents.delete(key);
  }

  if (recentEvents.size >= MAX_RECENT_EVENTS) {
    for (const [k, ts] of recentEvents.entries()) {
      if (now - ts > 300_000) {
        recentEvents.delete(k);
      }
    }
    // Hard eviction: if all entries are within the 5-minute window, evict oldest entries (FIFO/LRU)
    while (recentEvents.size >= MAX_RECENT_EVENTS) {
      const oldestKey = recentEvents.keys().next().value;
      if (!oldestKey) break;
      recentEvents.delete(oldestKey);
    }
  }

  recentEvents.set(key, now);
  return false;
}

/**
 * Checks whether the request carries a candidate authentication header before reading the body stream.
 */
function hasWebhookAuthHeader(request: Request): boolean {
  return Boolean(
    request.headers.get("x-zenvia-signature") ||
      request.headers.get("x-hub-signature-256") ||
      request.headers.get("x-webhook-signature") ||
      request.headers.get("x-zenvia-token") ||
      request.headers.get("x-webhook-token") ||
      request.headers.get("authorization"),
  );
}

/**
 * Validates webhook authenticity using timing-safe comparison.
 * Supports:
 * 1. HMAC-SHA256 payload signature (`x-zenvia-signature` / `x-hub-signature-256` / `x-webhook-signature` in hex or base64)
 *    + optional timestamp (`x-zenvia-timestamp` / `x-webhook-timestamp` with 5-minute window).
 * 2. Header token (`x-zenvia-token` / `x-webhook-token` / `Authorization`) ONLY when signature enforcement is explicitly disabled.
 * By default in production (`ZENVIA_WEBHOOK_REQUIRE_SIGNATURE=true`), cryptographic HMAC signature is mandatory.
 */
function isAuthorizedWebhook(request: Request, rawBody: string): boolean {
  const configuredSecret = process.env.ZENVIA_WEBHOOK_SECRET;
  if (!configuredSecret) {
    console.error(
      "[Zenvia Webhook] ZENVIA_WEBHOOK_SECRET não está configurado no servidor. Requisição rejeitada por segurança.",
    );
    return false;
  }

  if (process.env.NODE_ENV === "production" && !isHighEntropySecret(configuredSecret)) {
    console.error(
      "[Zenvia Webhook] ZENVIA_WEBHOOK_SECRET deve ter no mínimo 32 caracteres aleatórios com alta entropia em produção.",
    );
    return false;
  }

  const signatureHeader = (
    request.headers.get("x-zenvia-signature") ||
    request.headers.get("x-hub-signature-256") ||
    request.headers.get("x-webhook-signature") ||
    ""
  ).trim();

  if (signatureHeader) {
    const timestampHeader = (
      request.headers.get("x-zenvia-timestamp") ||
      request.headers.get("x-webhook-timestamp") ||
      ""
    ).trim();

    if (timestampHeader) {
      const tsNum = Number(timestampHeader);
      const tsMs = tsNum < 1e12 ? tsNum * 1000 : tsNum;
      if (!Number.isFinite(tsMs) || Math.abs(Date.now() - tsMs) > 300_000) {
        console.warn("[Zenvia Webhook] Assinatura rejeitada: timestamp fora da janela de 5 minutos.");
        return false;
      }
    }

    const signedPayload = timestampHeader ? `${timestampHeader}.${rawBody}` : rawBody;
    const expectedHex = crypto
      .createHmac("sha256", configuredSecret)
      .update(signedPayload)
      .digest("hex");
    const expectedBase64 = crypto
      .createHmac("sha256", configuredSecret)
      .update(signedPayload)
      .digest("base64");

    const cleanSig = signatureHeader.replace(/^sha256=/i, "").trim();
    const matchesHex = timingSafeEqualStrings(cleanSig.toLowerCase(), expectedHex.toLowerCase());
    const matchesBase64 = timingSafeEqualStrings(cleanSig, expectedBase64);
    return matchesHex || matchesBase64;
  }

  const requireSignature =
    process.env.ZENVIA_WEBHOOK_REQUIRE_SIGNATURE === "true" ||
    (process.env.NODE_ENV === "production" &&
      process.env.ZENVIA_WEBHOOK_REQUIRE_SIGNATURE !== "false");

  if (requireSignature) {
    return false;
  }

  const token =
    request.headers.get("x-zenvia-token") ||
    request.headers.get("x-webhook-token") ||
    request.headers.get("authorization")?.replace(/^Bearer\s+/i, "");

  if (!token) return false;

  return timingSafeEqualStrings(token, configuredSecret);
}

function timingSafeEqualStrings(aStr: string, bStr: string): boolean {
  try {
    const a = Buffer.from(aStr, "utf-8");
    const b = Buffer.from(bStr, "utf-8");
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
  } catch {
    return false;
  }
}

export const Route = createFileRoute("/api/public/zenvia/webhook")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        if (!hasWebhookAuthHeader(request)) {
          return new Response("Unauthorized", { status: 401 });
        }

        // Limit webhook body stream reading to 64KB (Item 6)
        let rawBody = "";
        try {
          rawBody = await readLimitedBody(request, 65536);
        } catch {
          return new Response("Payload Too Large", { status: 413 });
        }

        if (!isAuthorizedWebhook(request, rawBody)) {
          return new Response("Unauthorized", { status: 401 });
        }

        const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
        let body: Record<string, unknown> = {};
        try {
          body = JSON.parse(rawBody) as Record<string, unknown>;
        } catch {
          return new Response("Invalid JSON", { status: 400 });
        }

        const eventType = body.type as string | undefined;

        // Extract unique event or message ID (Item 18)
        const rawMessageId = (
          (body.id as string) ||
          (body.messageId as string) ||
          ((body.message as Record<string, unknown>)?.id as string)
        )?.trim();

        if (!rawMessageId) {
          return new Response("Missing event identifier", { status: 400 });
        }

        // Persistent deduplication (Item 18: Survives restarts, coordinates instances)
        const messageStatus = (body.messageStatus ?? {}) as {
          status?: string;
          code?: string;
          description?: string;
        };
        const statusSuffix = messageStatus.status ? `:${messageStatus.status}` : "";
        const dedupKey = `${eventType || "unknown"}:${rawMessageId}${statusSuffix}`;

        if (isMemoryReplay(dedupKey)) {
          return new Response("ok", { status: 200 });
        }

        const { error: dedupErr } = await supabaseAdmin
          .from("webhook_events")
          .insert({ id: dedupKey, event_type: eventType || "unknown" });

        if (dedupErr) {
          if (dedupErr.code === "23505" || dedupErr.message.includes("duplicate")) {
            console.log(`[Zenvia Webhook] Evento duplicado/replay ignorado no banco: ${dedupKey}`);
            return new Response("ok", { status: 200 });
          }
          // Fail closed on unexpected database failure: remove from memory cache and return 503
          recentEvents.delete(dedupKey);
          console.error(
            "[Zenvia Webhook] Falha ao persistir evento de deduplicação (abortando):",
            dedupErr.message,
          );
          return new Response("Service Unavailable", { status: 503 });
        }

        // 1. Tratar atualizações de status de entrega do Zenvia (MESSAGE_STATUS)
        if (eventType === "MESSAGE_STATUS") {
          const messageId = body.messageId as string | undefined;
          const zenviaStatus = messageStatus.status;
          const description = messageStatus.description || messageStatus.code || "Erro no canal";

          console.log(
            `[WEBHOOK STATUS] Recebido status "${zenviaStatus}" para mensagem ID ${messageId}.`,
          );

          if (messageId && (zenviaStatus === "REJECTED" || zenviaStatus === "FAILED")) {
            // Buscar pesquisa correspondente por ID de mensagem Zenvia
            const { data: survey } = await supabaseAdmin
              .from("surveys")
              .select("*")
              .eq("zenvia_message_id", messageId)
              .maybeSingle();

            if (survey && (survey.status === "sent" || survey.status === "pending")) {
              if (survey.email) {
                try {
                  // Re-validate SAP consent before overflowing to email (fail-closed)
                  const bp = await getBusinessPartnerContact(survey.card_code, true);
                  if (!bp) {
                    throw new Error(
                      "Parceiro de negócios não confirmado no SAP para validar consentimento de e-mail.",
                    );
                  }
                  const consent = hasExplicitSurveyConsent(bp.U_RecebePesquisa);
                  if (!consent.allowed) {
                    await supabaseAdmin
                      .from("surveys")
                      .update({
                        status: "failed",
                        error_message:
                          consent.reason ||
                          "Transbordo para e-mail cancelado: Cliente sem consentimento explícito no SAP.",
                        updated_at: new Date().toISOString(),
                      })
                      .eq("id", survey.id);
                    return new Response("ok", { status: 200 });
                  }

                  console.log(
                    `[WEBHOOK STATUS] Falha no WhatsApp detectada. Transbordando pesquisa ID ${survey.id} para e-mail cadastrado.`,
                  );
                  const { data: settings } = await supabaseAdmin
                    .from("app_settings")
                    .select("email_template_subject, email_template_body")
                    .eq("id", 1)
                    .maybeSingle();

                  const baseUrl = getSafeBaseUrl(request);
                  const emailSubject =
                    settings?.email_template_subject || "Pesquisa de Satisfação Petruz";
                  const emailBodyRaw = settings?.email_template_body || DEFAULT_EMAIL_BODY;

                  const html = renderEmailTemplate(emailBodyRaw, {
                    nome_cliente: survey.contact_name || survey.card_name || "",
                    id_pedido: survey.id,
                    baseUrl,
                  });

                  await sendEmail({
                    to: survey.email,
                    subject: emailSubject,
                    html,
                  });

                  await supabaseAdmin
                    .from("surveys")
                    .update({
                      status: "sent_email",
                      error_message: `WhatsApp rejeitado via webhook (${description}). Transbordado para E-mail.`,
                      updated_at: new Date().toISOString(),
                    })
                    .eq("id", survey.id);

                  console.log(
                    `[WEBHOOK STATUS] Pesquisa ID ${survey.id} transbordada com sucesso para e-mail.`,
                  );
                } catch (mailErr) {
                  console.error(
                    `[WEBHOOK STATUS] Erro ao transbordar para e-mail para pesquisa ID ${survey.id}:`,
                    mailErr,
                  );
                  await supabaseAdmin
                    .from("surveys")
                    .update({
                      status: "failed",
                      error_message: `WhatsApp rejeitado (${description}) e e-mail falhou (${mailErr instanceof Error ? mailErr.message : String(mailErr)})`,
                      updated_at: new Date().toISOString(),
                    })
                    .eq("id", survey.id);
                }
              } else {
                console.log(
                  `[WEBHOOK STATUS] WhatsApp falhou para pesquisa ID ${survey.id}, mas nenhum e-mail está cadastrado.`,
                );
                await supabaseAdmin
                  .from("surveys")
                  .update({
                    status: "failed",
                    error_message: `WhatsApp rejeitado via webhook: ${description}. Sem e-mail cadastrado.`,
                    updated_at: new Date().toISOString(),
                  })
                  .eq("id", survey.id);
              }
            }
          }

          return new Response("ok", { status: 200 });
        }

        // 2. Tratar mensagens recebidas do cliente (MESSAGE)
        const message = (body.message ?? {}) as {
          id?: string;
          from?: string;
          to?: string;
          direction?: string;
          contents?: Array<{ type?: string; text?: string }>;
        };

        // Se for mensagem de saída enviada pela própria empresa, apenas confirma o recebimento
        if (body.direction === "OUT" || message.direction === "OUT") {
          return new Response("ok", { status: 200 });
        }

        const messageId = (message.id || body.id || body.messageId) as string | undefined;

        const from = (message.from ?? "").replace(/\D+/g, "");
        const rawText = (message.contents ?? []).find((c) => c.type === "text")?.text?.trim() ?? "";
        // Finding 17: Limit text length to 1000 characters
        const text = rawText.slice(0, 1000);

        // Finding 17: Sanitize payload saved in DB to avoid uncontrolled storage growth
        const sanitizedPayload = {
          id: messageId,
          type: body.type,
          from,
          text,
          timestamp: body.timestamp || new Date().toISOString(),
        };

        // Registrar no log de respostas
        const score = parseScore(text);
        await supabaseAdmin.from("survey_responses").insert({
          phone: from,
          raw_text: text,
          parsed_score: score,
          payload: sanitizedPayload as never,
        });

        const maskedPhone = maskPhone(from);
        console.log(
          `[WEBHOOK] Mensagem recebida de ${maskedPhone}. Nota extraída: ${score !== null ? score : "nenhuma"} (tamanho texto: ${text.length})`,
        );

        if (from) {
          const phoneCandidates = getPhoneCandidates(from);

          // 2.1 Verificar se o cliente enviou comando de OPT-OUT ("Sair", "Parar", "Cancelar", etc.)
          if (isOptOutCommand(text)) {
            console.log(
              `[WEBHOOK] Comando de Opt-Out identificado do telefone ${maskedPhone}. Verificando correspondência no histórico...`,
            );

            // Localizar pesquisas associadas ao telefone e detectar possíveis ambiguidades entre clientes distintos
            const { data: recentSurveys } = await supabaseAdmin
              .from("surveys")
              .select("id, card_code, card_name")
              .in("phone", phoneCandidates)
              .order("created_at", { ascending: false })
              .limit(20);

            const distinctCardCodes = Array.from(
              new Set((recentSurveys ?? []).map((s) => s.card_code).filter(Boolean)),
            );
            const recentSurvey = recentSurveys?.[0];

            if (distinctCardCodes.length > 1) {
              console.warn(
                `[WEBHOOK] Ambiguidade detectada no Opt-Out para ${maskedPhone}: múltiplos clientes associados (${distinctCardCodes.join(", ")}). Descadastro automático no SAP bloqueado por segurança.`,
              );

              await supabaseAdmin.from("system_logs").insert({
                level: "warn",
                category: "opt_out_ambiguous",
                message: `Opt-Out via WhatsApp bloqueado por ambiguidade de telefone (${distinctCardCodes.length} clientes vinculados: ${distinctCardCodes.join(", ")}). Revisão manual necessária.`,
                details: JSON.stringify({
                  maskedPhone,
                  candidateCardCodes: distinctCardCodes,
                }),
              });
            } else if (distinctCardCodes.length === 1 && recentSurvey?.card_code) {
              const cardCode = recentSurvey.card_code;
              // Atualizar U_RecebePesquisa = "0" no SAP Service Layer apenas quando o cliente é inequívoco
              await updateBusinessPartnerOptOut(cardCode, true);

              // Atualizar registro local e gerar log de auditoria sem expor PII bruta
              if (recentSurvey.id) {
                await supabaseAdmin
                  .from("surveys")
                  .update({
                    status: "answered",
                    comment: "[OPT-OUT VIA WHATSAPP] Cliente solicitou descadastro.",
                    answered_at: new Date().toISOString(),
                  })
                  .eq("id", recentSurvey.id);
              }

              await supabaseAdmin.from("system_logs").insert({
                level: "info",
                category: "opt_out",
                message: `Cliente ${cardCode} (${recentSurvey.card_name}) optou por sair das pesquisas via WhatsApp. SAP atualizado (U_RecebePesquisa = 0).`,
                details: JSON.stringify({ maskedPhone, cardCode }),
              });
            } else {
              console.warn(
                `[WEBHOOK] Opt-Out recebido de ${maskedPhone}, mas nenhum CardCode correspondente foi encontrado no histórico de pesquisas.`,
              );
            }

            // Enviar mensagem amigável de confirmação de descadastro (customizável via Modelos de Mensagens)
            try {
              const { data: allTemplates } = await supabaseAdmin
                .from("message_templates")
                .select("id, name, body, type, is_default");

              const optOutCandidates = (allTemplates ?? []).filter(
                (t) => isTemplateActive(t) && getNormalizedCategory(t.type, t.name) === "sair",
              );

              const optOutTemplate =
                optOutCandidates.find((t) => t.is_default) || optOutCandidates[0];

              const defaultOptOutText =
                "Você foi descadastrado com sucesso das nossas pesquisas de satisfação. Agradecemos sua atenção e parceria! 🙏 Caso deseje reativar no futuro, entre em contato conosco.";

              const optOutReply = optOutTemplate?.body || defaultOptOutText;
              await sendWhatsAppText({ to: from, text: optOutReply });
              console.log(`[WEBHOOK] Confirmação de Opt-Out enviada com sucesso para ${maskedPhone}.`);
            } catch (err) {
              console.error("[WEBHOOK] Erro ao enviar confirmação de Opt-Out via WhatsApp:", err);
            }

            return new Response("ok", { status: 200 });
          }

          // 2.2 Fluxo normal de NPS: buscar última pesquisa enviada nos últimos 30 dias
          const since = new Date(Date.now() - 30 * 24 * 3600 * 1000).toISOString();
          const { data: surveys } = await supabaseAdmin
            .from("surveys")
            .select("id, status, score, comment")
            .in("phone", phoneCandidates)
            .gte("sent_at", since)
            .in("status", ["sent", "sent_email", "answered"])
            .order("sent_at", { ascending: false })
            .limit(1);

          const target = surveys?.[0];
          if (target) {
            const hasExistingScore = target.status === "answered" && target.score !== null;

            if (hasExistingScore) {
              // Single comment policy: only attach comment if none was recorded yet
              if (text && score === null && !target.comment) {
                await supabaseAdmin
                  .from("surveys")
                  .update({
                    comment: text.slice(0, 2000),
                    updated_at: new Date().toISOString(),
                  })
                  .eq("id", target.id)
                  .eq("status", "answered")
                  .is("comment", null);
              }
            } else if (score !== null) {
              await supabaseAdmin
                .from("surveys")
                .update({
                  status: "answered",
                  score,
                  comment: text ? text.slice(0, 2000) : null,
                  answered_at: new Date().toISOString(),
                })
                .eq("id", target.id)
                .in("status", ["sent", "sent_email", "pending"]);
            }

            // Resposta automática customizável de feedback/agradecimento ao cliente
            if (score !== null) {
              try {
                // 1. Buscar todos os templates do banco
                const { data: allTemplates } = await supabaseAdmin
                  .from("message_templates")
                  .select("id, name, body, type, is_default, zenvia_template_id");

                // 2. Filtrar apenas modelos ATIVOS
                const activeCandidates = (allTemplates ?? [])
                  .filter((t) => isTemplateActive(t))
                  .map((t) => ({
                    ...t,
                    range: getTemplateScoreRange(t),
                    category: getNormalizedCategory(t.type, t.name),
                  }));

                let matchedTemplateBody: string | null = null;

                // Prioridade 1: Modelo ativo do tipo INTERVALO cuja faixa abrange a nota
                const matchingIntervals = activeCandidates.filter(
                  (t) =>
                    t.category === "intervalo" &&
                    t.range &&
                    score >= t.range.min &&
                    score <= t.range.max,
                );

                if (matchingIntervals.length > 0) {
                  matchingIntervals.sort((a, b) => {
                    if (a.is_default !== b.is_default) {
                      return a.is_default ? -1 : 1;
                    }
                    const ampA = (a.range?.max ?? 10) - (a.range?.min ?? 0);
                    const ampB = (b.range?.max ?? 10) - (b.range?.min ?? 0);
                    return ampA - ampB;
                  });
                  matchedTemplateBody = matchingIntervals[0].body;
                }

                // Fallback padrão do sistema caso não haja modelo de intervalo ativo configurado para a nota
                const defaultPromoter =
                  "Muito obrigado pela sua resposta e pela excelente nota! Ficamos muito felizes em saber que teve uma boa experiência. 😊";
                const defaultPassive =
                  "Agradecemos o seu feedback! Trabalhamos constantemente para melhorar nossos serviços e sua opinião nos ajuda muito. 👍";
                const defaultDetractor =
                  "Agradecemos o seu feedback! Lamentamos que sua experiência não tenha sido ideal e entraremos em contato para entender como podemos melhorar. 🙏";

                const defaultMsg =
                  score >= 9 ? defaultPromoter : score >= 7 ? defaultPassive : defaultDetractor;

                const thankYouText = matchedTemplateBody || defaultMsg;

                await sendWhatsAppText({ to: from, text: thankYouText });

                console.log(
                  `[WEBHOOK] Resposta de feedback enviada para ${maskedPhone} (Nota: ${score}).`,
                );
              } catch (err) {
                console.error("Erro ao enviar mensagem automática de agradecimento:", err);
              }
            }
          } else {
            console.warn(
              `[WEBHOOK] Nenhuma pesquisa correspondente ativa encontrada nos últimos 30 dias para o remetente ${maskedPhone}.`,
            );
          }
        }

        return new Response("ok", { status: 200 });
      },
    },
  },
});

function maskPhone(phone: string): string {
  const digits = phone.replace(/\D+/g, "");
  if (digits.length <= 4) return "****";
  return `${"*".repeat(Math.max(4, digits.length - 4))}${digits.slice(-4)}`;
}

function parseScore(text: string): number | null {
  const m = text.match(/(?<![\d.,])(10|[0-9])(?![\d.,])/);
  if (!m) return null;
  const n = Number(m[1]);
  return n >= 0 && n <= 10 ? n : null;
}

function getPhoneCandidates(rawPhone: string): string[] {
  const digits = rawPhone.replace(/\D+/g, "");
  if (!digits) return [];
  const set = new Set<string>();
  set.add(rawPhone);
  set.add(digits);
  set.add(`+${digits}`);

  // Brasil (DDI 55)
  if (digits.startsWith("55")) {
    const sem55 = digits.slice(2);
    set.add(sem55);
    set.add(`+${sem55}`);
    // Se tem DDD + 9 dígitos (13 dígitos total ex: 55 91 9 9999 9999)
    if (digits.length === 13) {
      // variação sem o 9 (12 dígitos ex: 55 91 9999 9999)
      const sem9 = digits.slice(0, 4) + digits.slice(5);
      set.add(sem9);
      set.add(`+${sem9}`);
      set.add(sem9.slice(2));
      set.add(`+${sem9.slice(2)}`);
    } else if (digits.length === 12) {
      // variação com o 9 adicionado
      const com9 = digits.slice(0, 4) + "9" + digits.slice(4);
      set.add(com9);
      set.add(`+${com9}`);
      set.add(com9.slice(2));
      set.add(`+${com9.slice(2)}`);
    }
  } else if (digits.length === 10 || digits.length === 11) {
    // DDD + número sem DDI 55
    set.add(`55${digits}`);
    set.add(`+55${digits}`);
    if (digits.length === 11) {
      const sem9 = digits.slice(0, 2) + digits.slice(3);
      set.add(sem9);
      set.add(`+${sem9}`);
      set.add(`55${sem9}`);
      set.add(`+55${sem9}`);
    }
  }

  return Array.from(set);
}
