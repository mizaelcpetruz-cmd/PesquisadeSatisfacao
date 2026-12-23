import { createFileRoute } from "@tanstack/react-router";
import crypto from "crypto";
import { isHighEntropySecret, getSafeBaseUrl } from "@/core/config/env.server";
import { DEFAULT_EMAIL_BODY, renderEmailTemplate, sendEmail } from "@/integrations/email";
import { sendWhatsAppButtons, sendWhatsAppText } from "@/integrations/zenvia/zenvia.server";
import type {
  ZenviaWebhookEventPayload,
  ZenviaWebhookMessage,
  ZenviaWebhookMessageContent,
  ZenviaWebhookMessageStatus,
} from "@/integrations/zenvia/zenvia.types";
import { isOptOutCommand } from "@/core/utils/phone.utils";
import {
  getBusinessPartnerContact,
  updateBusinessPartnerOptOut,
  hasExplicitSurveyConsent,
} from "@/integrations/sap/sap-client.server";
import { readLimitedBody } from "@/core/security/http-safety";
import {
  getNormalizedCategory,
  getTemplateAudience,
  getTemplateScoreRange,
  isTemplateActive,
} from "@/features/templates/types";
import { getSurveyAudience } from "@/features/surveys/types";
import {
  buildTemplateVariables,
  renderTemplate,
} from "@/integrations/zenvia/zenvia.server";
import {
  extractSurveySequenceConfig,
  getCommentStep,
  getDoneStep,
  isClearOptOut,
  isSequenceStartButtonPayload,
  isSequenceTemplate,
  nextSurveyMove,
  type SurveyAnswers,
} from "@/features/surveys/sequence";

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
          console.warn("[WEBHOOK] Requisição rejeitada na autenticação/assinatura.");
          return new Response("Unauthorized", { status: 401 });
        }
        console.log("[WEBHOOK] Autenticação aceita.");

        const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
        let body: ZenviaWebhookEventPayload = {};
        try {
          body = JSON.parse(rawBody) as ZenviaWebhookEventPayload;
        } catch {
          return new Response("Invalid JSON", { status: 400 });
        }

        const eventType = body.type;

        // Extract unique event or message ID (Item 18)
        const rawMessageId = (
          body.id ||
          body.messageId ||
          body.message?.id ||
          body.event?.message?.id
        )?.trim();

        if (!rawMessageId) {
          return new Response("Missing event identifier", { status: 400 });
        }

        // Persistent deduplication (Item 18: Survives restarts, coordinates instances)
        const messageStatus: ZenviaWebhookMessageStatus = body.messageStatus ?? {};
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
        const message: ZenviaWebhookMessage = body.message ?? body.event?.message ?? {};

        // Se for mensagem de saída enviada pela própria empresa, apenas confirma o recebimento
        const direction = body.direction || message.direction || "IN";
        if (direction === "OUT") {
          return new Response("ok", { status: 200 });
        }

        const messageId = message.id || body.id || body.messageId;

        const from = (message.from ?? body.from ?? "").replace(/\D+/g, "");
        const inbound = extractInboundMessageContent(message.contents ?? body.contents);
        // Finding 17: Limit text length to 1000 characters
        const text = inbound.text;
        const buttonPayload = inbound.buttonPayload;

        // Finding 17: Sanitize payload saved in DB to avoid uncontrolled storage growth
        const sanitizedPayload = {
          id: messageId,
          type: body.type,
          from,
          text,
          ...(buttonPayload ? { buttonPayload } : {}),
          ...(inbound.contentType ? { contentType: inbound.contentType } : {}),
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
          `[WEBHOOK] Evento não duplicado (${dedupKey}) | direction=${direction} | telefone=${maskedPhone} | nota=${score !== null ? score : "nenhuma"} | textoLen=${text.length}${buttonPayload ? ` | payload=${buttonPayload}` : ""}`,
        );

        if (from) {
          const phoneCandidates = getPhoneCandidates(from);

          // Última pesquisa enviada a este telefone nos últimos 30 dias
          const since = new Date(Date.now() - 30 * 24 * 3600 * 1000).toISOString();
          const { data: surveys } = await supabaseAdmin
            .from("surveys")
            .select("*, message_templates(name, type)")
            .in("phone", phoneCandidates)
            .gte("sent_at", since)
            .in("status", ["sent", "sent_email", "answered"])
            .order("sent_at", { ascending: false })
            .limit(1);

          const target = surveys?.[0];
          const surveyStep = target?.survey_step ?? 0;
          const targetAudience = target ? getSurveyAudience(target) : "customer";
          const isSequence = Boolean(
            target &&
              (surveyStep > 0 ||
                (target.status !== "answered" &&
                  (isSequenceTemplate(target.message_templates?.name) ||
                    isSequenceStartButtonPayload(buttonPayload)))),
          );

          const sequenceConfig = isSequence
            ? extractSurveySequenceConfig(
                (
                  (
                    await supabaseAdmin
                      .from("app_settings")
                      .select("*")
                      .eq("id", 1)
                      .maybeSingle()
                  ).data ?? null
                ) as Record<string, unknown> | null,
                targetAudience,
              )
            : null;
          const commentStep = sequenceConfig ? getCommentStep(sequenceConfig) : 0;
          const doneStep = sequenceConfig ? getDoneStep(sequenceConfig) : 0;

          const isCommentReply =
            isSequence && surveyStep === commentStep && !isClearOptOut(text);

          // 2.1 Verificar se o cliente enviou comando de OPT-OUT ("Sair", "Parar", "Cancelar", etc. ou botão de saída)
          const isOptOut =
            isOptOutCommand(text) ||
            (buttonPayload !== null && isOptOutCommand(buttonPayload.replace(/[_-]+/g, " ")));
          if (isOptOut && !isCommentReply) {
            if (target && isSequence) {
              await supabaseAdmin
                .from("surveys")
                .update({ survey_step: doneStep })
                .eq("id", target.id);
            }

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
              const isTestRecord = cardCode.toUpperCase() === "TESTE";

              // Atualizar U_RecebePesquisa = "0" no SAP Service Layer apenas para clientes reais (nunca em disparos de teste)
              if (!isTestRecord) {
                await updateBusinessPartnerOptOut(cardCode, true);
              }

              // Atualizar registro local e gerar log de auditoria sem expor PII bruta
              if (recentSurvey.id) {
                await supabaseAdmin
                  .from("surveys")
                  .update({
                    status: "answered",
                    comment: isTestRecord
                      ? "[OPT-OUT VIA WHATSAPP - TESTE] Descadastro testado com sucesso (SAP não alterado)."
                      : "[OPT-OUT VIA WHATSAPP] Cliente solicitou descadastro.",
                    answered_at: new Date().toISOString(),
                  })
                  .eq("id", recentSurvey.id);
              }

              await supabaseAdmin.from("system_logs").insert({
                level: "info",
                category: "opt_out",
                message: isTestRecord
                  ? `Opt-Out recebido em disparo de teste (${maskedPhone}). SAP não foi alterado.`
                  : `Cliente ${cardCode} (${recentSurvey.card_name}) optou por sair das pesquisas via WhatsApp. SAP atualizado (U_RecebePesquisa = 0).`,
                details: JSON.stringify({ maskedPhone, cardCode, isTestRecord }),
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
                .select("*");

              const optOutCandidates = (allTemplates ?? []).filter(
                (t) =>
                  isTemplateActive(t) &&
                  getNormalizedCategory(t.type, t.name) === "sair" &&
                  getTemplateAudience(t) === targetAudience,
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

          // 2.2 Pesquisa em sequência (1 a 10 perguntas configuráveis)
          if (target && isSequence && sequenceConfig) {
            console.log(
              `[WEBHOOK] Pesquisa localizada (${target.id}) | stepAtual=${surveyStep} | template=${target.message_templates?.name || "?"}`,
            );

            const answers = (target.answers ?? {}) as SurveyAnswers;
            const move = nextSurveyMove(
              { step: surveyStep, answers },
              text,
              sequenceConfig,
              buttonPayload,
            );
            if (!move) {
              console.log(
                `[WEBHOOK] Mensagem ignorada pela sequência (${target.id}) | stepAtual=${surveyStep}`,
              );
              return new Response("ok", { status: 200 });
            }

            // Só avança se nenhuma outra mensagem do cliente tiver avançado a pesquisa antes
            const stayedSameStep = move.step === surveyStep;
            const answersChanged = JSON.stringify(move.answers) !== JSON.stringify(answers);
            let advanced: Array<{ id: string }> | null = null;
            let advanceErr: { message: string } | null = null;

            if (stayedSameStep && !answersChanged) {
              // Ex.: cliente clicou no botão "Sim" do pedido de comentário; aguarda o texto sem sobrescrever nada
              advanced = [{ id: target.id }];
            } else {
              const resAdv = await supabaseAdmin
                .from("surveys")
                .update({
                  survey_step: move.step,
                  answers: move.answers,
                  ...(move.comment ? { comment: move.comment.slice(0, 2000) } : {}),
                  ...(move.finished
                    ? { status: "answered", answered_at: new Date().toISOString() }
                    : {}),
                })
                .eq("id", target.id)
                .eq("survey_step", surveyStep)
                .select("id");
              advanced = resAdv.data;
              advanceErr = resAdv.error;
            }

            if (advanceErr) {
              console.error("[WEBHOOK] Erro ao gravar resposta da pesquisa:", advanceErr.message);
            }
            if (!advanced?.length) return new Response("ok", { status: 200 });

            console.log(
              `[WEBHOOK] Sequência avançada (${target.id}): step ${surveyStep} -> ${move.step}`,
            );

            try {
              let sendRes: { id: string };
              if (move.replyButtons?.length) {
                try {
                  sendRes = await sendWhatsAppButtons({
                    to: from,
                    body: move.reply,
                    buttons: move.replyButtons,
                  });
                } catch (btnErr) {
                  console.warn(
                    `[WEBHOOK] Botões interativos falharam na etapa ${move.step}, enviando texto simples:`,
                    btnErr instanceof Error ? btnErr.message : btnErr,
                  );
                  sendRes = await sendWhatsAppText({ to: from, text: move.reply });
                }
              } else {
                sendRes = await sendWhatsAppText({ to: from, text: move.reply });
              }
              console.log(
                `[WEBHOOK] Etapa ${move.step} enviada via Zenvia (messageId=${sendRes.id}, telefone=${maskedPhone}).`,
              );
            } catch (err) {
              const errMsg = err instanceof Error ? err.message : String(err);
              console.error(
                `[WEBHOOK] Erro ao enviar etapa ${move.step} da pesquisa (${target.id}):`,
                errMsg,
              );
              await supabaseAdmin.from("system_logs").insert({
                level: "error",
                category: "webhook_sequence_send_error",
                message: `Falha ao enviar etapa ${move.step} da pesquisa ${target.id} para ${maskedPhone}: ${errMsg}`,
                details: JSON.stringify({
                  surveyId: target.id,
                  fromStep: surveyStep,
                  attemptedStep: move.step,
                }),
              });
              // O cliente não recebeu a próxima pergunta: volta a etapa para ele poder responder de novo
              if (move.step !== doneStep) {
                await supabaseAdmin
                  .from("surveys")
                  .update({
                    survey_step: surveyStep,
                    answers,
                    status: target.status,
                    answered_at: target.answered_at,
                  })
                  .eq("id", target.id)
                  .eq("survey_step", move.step);
              }
            }
            return new Response("ok", { status: 200 });
          }

          // 2.3 Pesquisa antiga, com nota única de 0 a 10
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
                  .select("*");

                // 2. Filtrar apenas modelos ATIVOS do mesmo público (cliente vs fornecedor)
                const activeCandidates = (allTemplates ?? [])
                  .filter(
                    (t) =>
                      isTemplateActive(t) && getTemplateAudience(t) === targetAudience,
                  )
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

                const rawThankYouText = matchedTemplateBody || defaultMsg;
                const replyVars = buildTemplateVariables({
                  contactName: target.contact_name,
                  cardName: target.card_name,
                  docNum: target.sap_doc_num,
                });
                const thankYouText = renderTemplate(rawThankYouText, replyVars);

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

function extractInboundMessageContent(
  contents?: ZenviaWebhookMessageContent[],
): { text: string; buttonPayload: string | null; contentType: string | null } {
  const list = Array.isArray(contents) ? contents : [];
  const item =
    list.find(
      (c) =>
        c &&
        c.type !== "json" &&
        (c.type === "text" ||
          c.type === "button" ||
          c.type === "reply" ||
          typeof c.payload === "string" ||
          typeof c.text === "string" ||
          Boolean(c.button) ||
          Boolean(c.reply)),
    ) ?? list.find((c) => c && c.type !== "json");

  if (!item) {
    return { text: "", buttonPayload: null, contentType: null };
  }

  const rawPayload = (
    (typeof item.payload === "string" ? item.payload : undefined) ??
    item.button?.payload ??
    item.reply?.payload ??
    item.reply?.id ??
    item.button?.id ??
    item.id ??
    ""
  ).trim();

  const rawText = (
    item.text ??
    item.button?.text ??
    item.reply?.title ??
    item.title ??
    rawPayload
  ).trim();

  return {
    text: rawText.slice(0, 1000),
    buttonPayload: rawPayload ? rawPayload.slice(0, 200) : null,
    contentType: item.type ?? null,
  };
}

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
