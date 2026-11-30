import { createFileRoute } from "@tanstack/react-router";
import { generateSurveyToken, verifySurveyToken, escapeHtml } from "@/core/security/survey-token";
import { checkSharedRateLimit, getClientIp } from "@/core/security/rate-limiter";
import { readLimitedBody, withSecurityHeaders as attachSecurityHeaders } from "@/core/security/http-safety";

const withSecurityHeaders = (res: Response) => attachSecurityHeaders(res, { allowScripts: false });

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SCORE_REGEX = /^(?:10|[0-9])$/;

export const Route = createFileRoute("/api/public/nps/responder")({
  server: {
    handlers: {
      /**
       * GET Handler: READ-ONLY.
       * Displays the explicit confirmation screen for the client to confirm their score.
       * DOES NOT mutate the database under any circumstance (Item 1: Prevents email scanners from voting).
       */
      GET: async ({ request }) => {
        const clientIp = getClientIp(request);
        if (!(await checkSharedRateLimit(`nps_get_${clientIp}`, 30, 60 * 1000))) {
          return withSecurityHeaders(
            new Response(
              renderErrorPage("Muitas requisições. Por favor, aguarde um minuto e tente novamente."),
              { status: 429, headers: { "Content-Type": "text/html; charset=utf-8" } },
            ),
          );
        }

        const url = new URL(request.url);
        const pedido = url.searchParams.get("pedido")?.trim();
        const notaStr = url.searchParams.get("nota")?.trim();
        const token = url.searchParams.get("token")?.trim() || "";

        if (!pedido || !notaStr) {
          return withSecurityHeaders(
            new Response(renderErrorPage("Parâmetros inválidos ou ausentes na URL."), {
              status: 400,
              headers: { "Content-Type": "text/html; charset=utf-8" },
            }),
          );
        }

        if (!UUID_REGEX.test(pedido)) {
          return withSecurityHeaders(
            new Response(
              renderErrorPage("Identificador de pesquisa inválido. Use o link oficial enviado."),
              { status: 400, headers: { "Content-Type": "text/html; charset=utf-8" } },
            ),
          );
        }

        if (!SCORE_REGEX.test(notaStr)) {
          return withSecurityHeaders(
            new Response(
              renderErrorPage("Nota inválida. Deve ser um número inteiro entre 0 e 10."),
              { status: 400, headers: { "Content-Type": "text/html; charset=utf-8" } },
            ),
          );
        }
        const nota = Number(notaStr);

        // Verify cryptographic capability token with expiration (Item 4)
        if (!verifySurveyToken(pedido, token)) {
          return withSecurityHeaders(
            new Response(
              renderErrorPage("Link de pesquisa inválido ou expirado. Para sua segurança, utilize o link oficial recebido."),
              { status: 403, headers: { "Content-Type": "text/html; charset=utf-8" } },
            ),
          );
        }

        const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

        // Fetch survey by UUID
        const { data: survey, error: fetchErr } = await supabaseAdmin
          .from("surveys")
          .select("id, status, score, comment, contact_name, card_name, answered_at")
          .eq("id", pedido)
          .maybeSingle();

        if (fetchErr || !survey) {
          return withSecurityHeaders(
            new Response(
              renderErrorPage("Pesquisa correspondente não localizada no sistema."),
              { status: 404, headers: { "Content-Type": "text/html; charset=utf-8" } },
            ),
          );
        }

        // If already answered, show status screen (Item 1 & 2: read-only)
        if (survey.status === "answered") {
          return withSecurityHeaders(
            new Response(
              renderAlreadyAnsweredPage({
                score: survey.score,
                answeredAt: survey.answered_at,
                hasComment: Boolean(survey.comment),
                pedido: survey.id,
                token,
              }),
              { headers: { "Content-Type": "text/html; charset=utf-8" } },
            ),
          );
        }

        // Only allow active sent/pending/sent_email surveys to display confirmation
        if (
          survey.status !== "sent" &&
          survey.status !== "sent_email" &&
          survey.status !== "pending"
        ) {
          return withSecurityHeaders(
            new Response(
              renderErrorPage("Esta pesquisa não está ativa para recebimento de respostas."),
              { status: 400, headers: { "Content-Type": "text/html; charset=utf-8" } },
            ),
          );
        }

        // Render explicit confirmation page (Item 1)
        const clientName = survey.contact_name || survey.card_name || "Cliente";
        return withSecurityHeaders(
          new Response(
            renderConfirmScorePage({
              pedido: survey.id,
              token,
              nota,
              clientName,
            }),
            { headers: { "Content-Type": "text/html; charset=utf-8" } },
          ),
        );
      },

      /**
       * POST Handler: ATOMIC & IRREVERSIBLE MUTATION.
       * Executes score registration or comment addition with state enforcement.
       */
      POST: async ({ request }) => {
        const clientIp = getClientIp(request);
        if (!(await checkSharedRateLimit(`nps_post_${clientIp}`, 15, 60 * 1000))) {
          return withSecurityHeaders(
            new Response(
              renderErrorPage("Muitas tentativas. Aguarde um minuto antes de enviar novamente."),
              { status: 429, headers: { "Content-Type": "text/html; charset=utf-8" } },
            ),
          );
        }

        const contentType = request.headers.get("content-type") || "";
        if (
          !contentType.includes("application/x-www-form-urlencoded") &&
          !contentType.includes("application/json")
        ) {
          return withSecurityHeaders(
            new Response(renderErrorPage("Formato de requisição inválido."), {
              status: 415,
              headers: { "Content-Type": "text/html; charset=utf-8" },
            }),
          );
        }

        let rawBody = "";
        try {
          // Stream-level body reading limited to 16 KB (Item 6)
          rawBody = await readLimitedBody(request, 16384);
        } catch (err: unknown) {
          const msg = err instanceof Error ? err.message : "Erro ao ler payload";
          return withSecurityHeaders(
            new Response(renderErrorPage(msg), {
              status: 413,
              headers: { "Content-Type": "text/html; charset=utf-8" },
            }),
          );
        }

        let action = "confirm_score";
        let pedido = "";
        let token = "";
        let notaVal: number | null = null;
        let comentario = "";

        if (contentType.includes("application/json")) {
          try {
            const json = JSON.parse(rawBody) as Record<string, unknown>;
            action = String(json.action || "confirm_score").trim();
            pedido = String(json.pedido || "").trim();
            token = String(json.token || "").trim();
            if (json.nota != null && SCORE_REGEX.test(String(json.nota))) {
              notaVal = Number(json.nota);
            }
            comentario = String(json.comentario || "").trim().slice(0, 2000);
          } catch {
            return withSecurityHeaders(
              new Response(renderErrorPage("JSON inválido no corpo da requisição."), {
                status: 400,
                headers: { "Content-Type": "text/html; charset=utf-8" },
              }),
            );
          }
        } else {
          const formData = new URLSearchParams(rawBody);
          action = formData.get("action")?.trim() || "confirm_score";
          pedido = formData.get("pedido")?.trim() || "";
          token = formData.get("token")?.trim() || "";
          const nStr = formData.get("nota")?.trim() || "";
          if (SCORE_REGEX.test(nStr)) {
            notaVal = Number(nStr);
          }
          comentario = (formData.get("comentario") || "").trim().slice(0, 2000);
        }

        if (!pedido || !UUID_REGEX.test(pedido)) {
          return withSecurityHeaders(
            new Response(renderErrorPage("Identificador de pesquisa inválido."), {
              status: 400,
              headers: { "Content-Type": "text/html; charset=utf-8" },
            }),
          );
        }

        if (!token || !verifySurveyToken(pedido, token)) {
          return withSecurityHeaders(
            new Response(
              renderErrorPage("Acesso não autorizado para registrar dados nesta pesquisa."),
              { status: 403, headers: { "Content-Type": "text/html; charset=utf-8" } },
            ),
          );
        }

        // Per-survey rate limit independent of IP
        if (!(await checkSharedRateLimit(`nps_post_pedido_${pedido}`, 10, 60 * 1000))) {
          return withSecurityHeaders(
            new Response(
              renderErrorPage("Muitas requisições para esta pesquisa. Aguarde um minuto."),
              { status: 429, headers: { "Content-Type": "text/html; charset=utf-8" } },
            ),
          );
        }

        const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

        // Action 1: Confirm Score (Explicit Client Submission, Item 1 & 2)
        if (action === "confirm_score") {
          if (notaVal === null || notaVal < 0 || notaVal > 10) {
            return withSecurityHeaders(
              new Response(renderErrorPage("Nota inválida para confirmação."), {
                status: 400,
                headers: { "Content-Type": "text/html; charset=utf-8" },
              }),
            );
          }

          // ATOMIC UPDATE: only update if status is still pending, sent, or sent_email (Item 2)
          const nowIso = new Date().toISOString();
          const { data: updatedSurvey, error: updateErr } = await supabaseAdmin
            .from("surveys")
            .update({
              status: "answered",
              score: notaVal,
              comment: comentario || null,
              answered_at: nowIso,
              updated_at: nowIso,
            })
            .eq("id", pedido)
            .in("status", ["sent", "sent_email", "pending"])
            .select("id, score, comment, answered_at")
            .maybeSingle();

          if (updateErr) {
            console.error("[NPS Responder] Erro atômico ao gravar nota:", updateErr.message);
          }

          // If no row was updated, check whether it was already answered or is in an ineligible state
          if (!updatedSurvey) {
            const { data: existing } = await supabaseAdmin
              .from("surveys")
              .select("status, score, comment, answered_at")
              .eq("id", pedido)
              .maybeSingle();

            if (existing?.status === "answered") {
              return withSecurityHeaders(
                new Response(
                  renderAlreadyAnsweredPage({
                    score: existing.score ?? notaVal,
                    answeredAt: existing.answered_at ?? nowIso,
                    hasComment: Boolean(existing.comment),
                    pedido,
                    token,
                    notice: "Sua resposta já havia sido gravada anteriormente e foi preservada.",
                  }),
                  { headers: { "Content-Type": "text/html; charset=utf-8" } },
                ),
              );
            }

            return withSecurityHeaders(
              new Response(
                renderErrorPage(
                  "Esta pesquisa não está em estado elegível para recebimento de respostas.",
                ),
                { status: 400, headers: { "Content-Type": "text/html; charset=utf-8" } },
              ),
            );
          }

          // Load thank you message from settings
          const { data: settings } = await supabaseAdmin
            .from("app_settings")
            .select("thank_you_promoter, thank_you_detractor")
            .eq("id", 1)
            .maybeSingle();

          const defaultPromoter =
            "Muito obrigado pela sua resposta e pela excelente nota! Ficamos muito felizes em saber que teve uma boa experiência. 😊";
          const defaultPassive =
            "Agradecemos o seu feedback! Trabalhamos constantemente para melhorar nossos serviços e sua opinião nos ajuda muito. 👍";
          const defaultDetractor =
            "Agradecemos o seu feedback! Lamentamos que sua experiência não tenha sido ideal e entraremos em contato para entender como podemos melhorar. 🙏";

          const thankYouMessage =
            notaVal >= 9
              ? settings?.thank_you_promoter || defaultPromoter
              : notaVal >= 7
                ? defaultPassive
                : settings?.thank_you_detractor || defaultDetractor;

          return withSecurityHeaders(
            new Response(
              renderSuccessPage({
                nota: notaVal,
                message: thankYouMessage,
                hasComment: Boolean(comentario),
                pedido,
                token,
              }),
              { headers: { "Content-Type": "text/html; charset=utf-8" } },
            ),
          );
        }

        // Action 2: Add Comment to already answered survey (Item 3)
        if (action === "add_comment") {
          if (!comentario) {
            return withSecurityHeaders(
              new Response(renderErrorPage("Por favor, digite um comentário antes de enviar."), {
                status: 400,
                headers: { "Content-Type": "text/html; charset=utf-8" },
              }),
            );
          }

          // Policy (Item 3): Comment can only be added to an answered survey that has no comment yet (single-submission)
          const { data: updatedCommentSurvey, error: commentErr } = await supabaseAdmin
            .from("surveys")
            .update({
              comment: comentario,
              updated_at: new Date().toISOString(),
            })
            .eq("id", pedido)
            .eq("status", "answered")
            .is("comment", null) // Single-submission restriction
            .select("id")
            .maybeSingle();

          if (commentErr || !updatedCommentSurvey) {
            return withSecurityHeaders(
              new Response(
                renderErrorPage(
                  "O comentário para esta pesquisa já foi gravado anteriormente ou a pesquisa não aceita novos comentários.",
                ),
                { status: 409, headers: { "Content-Type": "text/html; charset=utf-8" } },
              ),
            );
          }

          return withSecurityHeaders(
            new Response(renderCommentSuccessPage(), {
              headers: { "Content-Type": "text/html; charset=utf-8" },
            }),
          );
        }

        return withSecurityHeaders(
          new Response(renderErrorPage("Ação não reconhecida."), {
            status: 400,
            headers: { "Content-Type": "text/html; charset=utf-8" },
          }),
        );
      },
    },
  },
});

/* =========================================================================
   HTML Renderers (Strictly escaped against XSS)
========================================================================= */

function renderConfirmScorePage(opts: {
  pedido: string;
  token: string;
  nota: number;
  clientName: string;
}): string {
  const safePedido = escapeHtml(opts.pedido);
  const safeToken = escapeHtml(opts.token);
  const safeNota = escapeHtml(opts.nota);
  const safeClientName = escapeHtml(opts.clientName);

  return `<!doctype html>
<html lang="pt-BR">
  <head>
    <meta charset="utf-8" />
    <title>Confirmar Avaliação - Petruz</title>
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <link href="https://fonts.googleapis.com/css2?family=Outfit:wght@300;400;600;700&display=swap" rel="stylesheet" />
    <style>
      body {
        font-family: 'Outfit', sans-serif;
        background-color: #0c0516;
        color: #f3f4f6;
        display: grid;
        place-items: center;
        min-height: 100vh;
        margin: 0;
        padding: 1.5rem;
      }
      .card {
        background: rgba(26, 15, 42, 0.7);
        border: 1px solid rgba(139, 92, 246, 0.2);
        backdrop-filter: blur(16px);
        max-width: 32rem;
        width: 100%;
        text-align: center;
        padding: 2.5rem;
        border-radius: 1rem;
        box-shadow: 0 10px 30px rgba(0, 0, 0, 0.5);
      }
      .score-circle {
        width: 5.5rem;
        height: 5.5rem;
        border-radius: 50%;
        background: rgba(139, 92, 246, 0.15);
        border: 3px solid #8b5cf6;
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        margin: 0 auto 1.5rem;
        font-size: 2rem;
        font-weight: 700;
        color: #ffffff;
      }
      .score-circle span {
        font-size: 0.75rem;
        font-weight: 400;
        color: #a78bfa;
      }
      h1 { font-size: 1.6rem; font-weight: 700; margin: 0 0 0.5rem; color: #ffffff; }
      p { color: #9ca3af; font-size: 1rem; line-height: 1.5; margin: 0 0 1.5rem; }
      .client-greeting { color: #c4b5fd; font-weight: 600; margin-bottom: 0.5rem; }
      .feedback-form { text-align: left; margin-top: 1.5rem; }
      .feedback-form label { display: block; font-size: 0.85rem; font-weight: 600; margin-bottom: 0.5rem; color: #d1d5db; }
      .feedback-form textarea {
        width: 100%; box-sizing: border-box; background: rgba(12, 5, 22, 0.9);
        border: 1px solid rgba(139, 92, 246, 0.3); border-radius: 0.5rem;
        padding: 0.75rem; color: #ffffff; font-family: inherit; font-size: 0.95rem;
        resize: vertical; min-height: 5rem; margin-bottom: 1.25rem; outline: none;
      }
      .feedback-form textarea:focus { border-color: #8b5cf6; }
      .btn-confirm {
        background: #10b981; color: #ffffff; font-weight: 700; border: none;
        border-radius: 0.5rem; padding: 0.85rem 1.5rem; font-size: 1.05rem;
        cursor: pointer; width: 100%; transition: background 0.2s, transform 0.1s;
      }
      .btn-confirm:hover { background: #059669; }
      .btn-confirm:active { transform: scale(0.98); }
    </style>
  </head>
  <body>
    <div class="card">
      <div class="score-circle">
        ${safeNota}
        <span>de 10</span>
      </div>
      <div class="client-greeting">Olá, ${safeClientName}!</div>
      <h1>Confirmar Avaliação</h1>
      <p>Você selecionou a nota <strong>${safeNota}/10</strong> para o seu atendimento na Petruz. Clique no botão abaixo para registrar sua resposta.</p>

      <form class="feedback-form" method="POST" action="/api/public/nps/responder">
        <input type="hidden" name="action" value="confirm_score" />
        <input type="hidden" name="pedido" value="${safePedido}" />
        <input type="hidden" name="token" value="${safeToken}" />
        <input type="hidden" name="nota" value="${safeNota}" />
        
        <label for="comentario">Deseja adicionar algum comentário ou sugestão? (Opcional)</label>
        <textarea id="comentario" name="comentario" maxlength="2000" placeholder="Escreva aqui seu feedback..."></textarea>
        
        <button type="submit" class="btn-confirm">✓ Confirmar e Enviar Avaliação</button>
      </form>
    </div>
  </body>
</html>`;
}

function renderSuccessPage(opts: {
  nota: number;
  message: string;
  hasComment: boolean;
  pedido: string;
  token: string;
}): string {
  const safeNota = escapeHtml(opts.nota);
  const safeMessage = escapeHtml(opts.message);
  const safePedido = escapeHtml(opts.pedido);
  const safeToken = escapeHtml(opts.token);

  return `<!doctype html>
<html lang="pt-BR">
  <head>
    <meta charset="utf-8" />
    <title>Resposta Confirmada - Petruz</title>
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <link href="https://fonts.googleapis.com/css2?family=Outfit:wght@300;400;600;700&display=swap" rel="stylesheet" />
    <style>
      body {
        font-family: 'Outfit', sans-serif;
        background-color: #0c0516; color: #f3f4f6;
        display: grid; place-items: center; min-height: 100vh; margin: 0; padding: 1.5rem;
      }
      .card {
        background: rgba(26, 15, 42, 0.7); border: 1px solid rgba(139, 92, 246, 0.2);
        backdrop-filter: blur(16px); max-width: 32rem; width: 100%; text-align: center;
        padding: 3rem 2.5rem; border-radius: 1rem; box-shadow: 0 10px 30px rgba(0, 0, 0, 0.5);
      }
      .circle {
        width: 5rem; height: 5rem; border-radius: 50%; background: rgba(16, 185, 129, 0.15);
        border: 2px solid #10b981; display: flex; align-items: center; justify-content: center;
        margin: 0 auto 1.5rem;
      }
      .circle svg { width: 2.5rem; height: 2.5rem; color: #10b981; }
      .badge {
        display: inline-block; background: rgba(139, 92, 246, 0.15); color: #a78bfa;
        font-weight: 600; font-size: 0.85rem; padding: 0.25rem 0.75rem; border-radius: 9999px;
        margin-bottom: 1.5rem; border: 1px solid rgba(139, 92, 246, 0.25);
      }
      h1 { font-size: 1.75rem; font-weight: 700; margin: 0 0 1rem; color: #ffffff; }
      p { color: #9ca3af; font-size: 1.05rem; line-height: 1.6; margin: 0; }
      .comment-box {
        margin-top: 2rem; border-top: 1px solid rgba(255, 255, 255, 0.08);
        padding-top: 2rem; text-align: left;
      }
      .comment-box label { display: block; font-size: 0.85rem; font-weight: 600; margin-bottom: 0.5rem; color: #d1d5db; }
      .comment-box textarea {
        width: 100%; box-sizing: border-box; background: rgba(12, 5, 22, 0.9);
        border: 1px solid rgba(139, 92, 246, 0.3); border-radius: 0.5rem;
        padding: 0.75rem; color: #ffffff; font-family: inherit; font-size: 0.95rem;
        resize: vertical; min-height: 5rem; margin-bottom: 1rem; outline: none;
      }
      .comment-box button {
        background: #8b5cf6; color: #ffffff; font-weight: 600; border: none;
        border-radius: 0.5rem; padding: 0.75rem 1.5rem; font-size: 0.95rem;
        cursor: pointer; width: 100%; transition: background 0.2s;
      }
      .comment-box button:hover { background: #7c3aed; }
    </style>
  </head>
  <body>
    <div class="card">
      <div class="circle">
        <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="2.5" stroke="currentColor">
          <path stroke-linecap="round" stroke-linejoin="round" d="M4.5 12.75l6 6 9-13.5" />
        </svg>
      </div>
      <div class="badge">Nota registrada: ${safeNota}/10</div>
      <h1>Muito Obrigado!</h1>
      <p>${safeMessage}</p>

      ${
        !opts.hasComment
          ? `
      <div class="comment-box">
        <form method="POST" action="/api/public/nps/responder">
          <input type="hidden" name="action" value="add_comment" />
          <input type="hidden" name="pedido" value="${safePedido}" />
          <input type="hidden" name="token" value="${safeToken}" />
          <label for="comentario">Deseja complementar com alguma observação? (Opcional)</label>
          <textarea id="comentario" name="comentario" maxlength="2000" placeholder="Escreva aqui seu feedback adicional..."></textarea>
          <button type="submit">Enviar Comentário</button>
        </form>
      </div>`
          : ""
      }
    </div>
  </body>
</html>`;
}

function renderAlreadyAnsweredPage(opts: {
  score: number | null;
  answeredAt: string | null;
  hasComment: boolean;
  pedido: string;
  token: string;
  notice?: string;
}): string {
  const safeScore = opts.score !== null ? escapeHtml(opts.score) : "—";
  const safeNotice = opts.notice ? escapeHtml(opts.notice) : "";
  const safePedido = escapeHtml(opts.pedido);
  const safeToken = escapeHtml(opts.token);

  return `<!doctype html>
<html lang="pt-BR">
  <head>
    <meta charset="utf-8" />
    <title>Pesquisa Já Respondida - Petruz</title>
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <link href="https://fonts.googleapis.com/css2?family=Outfit:wght@300;400;600;700&display=swap" rel="stylesheet" />
    <style>
      body {
        font-family: 'Outfit', sans-serif;
        background-color: #0c0516; color: #f3f4f6;
        display: grid; place-items: center; min-height: 100vh; margin: 0; padding: 1.5rem;
      }
      .card {
        background: rgba(26, 15, 42, 0.7); border: 1px solid rgba(139, 92, 246, 0.2);
        backdrop-filter: blur(16px); max-width: 32rem; width: 100%; text-align: center;
        padding: 3rem 2.5rem; border-radius: 1rem; box-shadow: 0 10px 30px rgba(0, 0, 0, 0.5);
      }
      .circle {
        width: 5rem; height: 5rem; border-radius: 50%; background: rgba(59, 130, 246, 0.15);
        border: 2px solid #3b82f6; display: flex; align-items: center; justify-content: center;
        margin: 0 auto 1.5rem;
      }
      .circle svg { width: 2.5rem; height: 2.5rem; color: #3b82f6; }
      .badge {
        display: inline-block; background: rgba(59, 130, 246, 0.15); color: #93c5fd;
        font-weight: 600; font-size: 0.85rem; padding: 0.25rem 0.75rem; border-radius: 9999px;
        margin-bottom: 1.5rem; border: 1px solid rgba(59, 130, 246, 0.25);
      }
      h1 { font-size: 1.6rem; font-weight: 700; margin: 0 0 1rem; color: #ffffff; }
      p { color: #9ca3af; font-size: 1rem; line-height: 1.6; margin: 0 0 1.5rem; }
      .notice { background: rgba(139, 92, 246, 0.15); border: 1px solid #8b5cf6; padding: 0.75rem; border-radius: 0.5rem; margin-bottom: 1.5rem; color: #e9d5ff; font-size: 0.9rem; }
      .comment-box {
        margin-top: 1.5rem; border-top: 1px solid rgba(255, 255, 255, 0.08);
        padding-top: 1.5rem; text-align: left;
      }
      .comment-box label { display: block; font-size: 0.85rem; font-weight: 600; margin-bottom: 0.5rem; color: #d1d5db; }
      .comment-box textarea {
        width: 100%; box-sizing: border-box; background: rgba(12, 5, 22, 0.9);
        border: 1px solid rgba(139, 92, 246, 0.3); border-radius: 0.5rem;
        padding: 0.75rem; color: #ffffff; font-family: inherit; font-size: 0.95rem;
        resize: vertical; min-height: 5rem; margin-bottom: 1rem; outline: none;
      }
      .comment-box button {
        background: #8b5cf6; color: #ffffff; font-weight: 600; border: none;
        border-radius: 0.5rem; padding: 0.75rem 1.5rem; font-size: 0.95rem;
        cursor: pointer; width: 100%; transition: background 0.2s;
      }
      .comment-box button:hover { background: #7c3aed; }
    </style>
  </head>
  <body>
    <div class="card">
      <div class="circle">
        <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="2.5" stroke="currentColor">
          <path stroke-linecap="round" stroke-linejoin="round" d="M9 12.75L11.25 15 15 9.75M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
        </svg>
      </div>
      <div class="badge">Nota registrada: ${safeScore}/10</div>
      ${safeNotice ? `<div class="notice">${safeNotice}</div>` : ""}
      <h1>Avaliação Já Registrada</h1>
      <p>Sua opinião já foi registrada com sucesso no nosso sistema. Para garantir a integridade da pesquisa, cada avaliação é única e definitiva.</p>

      ${
        !opts.hasComment
          ? `
      <div class="comment-box">
        <form method="POST" action="/api/public/nps/responder">
          <input type="hidden" name="action" value="add_comment" />
          <input type="hidden" name="pedido" value="${safePedido}" />
          <input type="hidden" name="token" value="${safeToken}" />
          <label for="comentario">Deseja adicionar algum comentário ou observação? (Opcional)</label>
          <textarea id="comentario" name="comentario" maxlength="2000" placeholder="Escreva aqui seu feedback adicional..."></textarea>
          <button type="submit">Enviar Comentário</button>
        </form>
      </div>`
          : ""
      }
    </div>
  </body>
</html>`;
}

function renderCommentSuccessPage(): string {
  return `<!doctype html>
<html lang="pt-BR">
  <head>
    <meta charset="utf-8" />
    <title>Comentário Registrado - Petruz</title>
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <link href="https://fonts.googleapis.com/css2?family=Outfit:wght@300;400;600;700&display=swap" rel="stylesheet" />
    <style>
      body {
        font-family: 'Outfit', sans-serif;
        background-color: #0c0516; color: #f3f4f6;
        display: grid; place-items: center; min-height: 100vh; margin: 0; padding: 1.5rem;
      }
      .card {
        background: rgba(26, 15, 42, 0.7); border: 1px solid rgba(139, 92, 246, 0.2);
        backdrop-filter: blur(16px); max-width: 32rem; width: 100%; text-align: center;
        padding: 3rem 2.5rem; border-radius: 1rem; box-shadow: 0 10px 30px rgba(0, 0, 0, 0.5);
      }
      .circle {
        width: 5rem; height: 5rem; border-radius: 50%; background: rgba(16, 185, 129, 0.15);
        border: 2px solid #10b981; display: flex; align-items: center; justify-content: center;
        margin: 0 auto 1.5rem;
      }
      .circle svg { width: 2.5rem; height: 2.5rem; color: #10b981; }
      h1 { font-size: 1.75rem; font-weight: 700; margin: 0 0 1rem; color: #ffffff; }
      p { color: #9ca3af; font-size: 1.05rem; line-height: 1.6; margin: 0; }
    </style>
  </head>
  <body>
    <div class="card">
      <div class="circle">
        <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="2.5" stroke="currentColor">
          <path stroke-linecap="round" stroke-linejoin="round" d="M4.5 12.75l6 6 9-13.5" />
        </svg>
      </div>
      <h1>Comentário Registrado!</h1>
      <p>Agradecemos sinceramente a sua opinião adicional. Ela foi gravada com sucesso no nosso sistema.</p>
    </div>
  </body>
</html>`;
}

function renderErrorPage(message: string): string {
  const safeMessage = escapeHtml(message);
  return `<!doctype html>
<html lang="pt-BR">
  <head>
    <meta charset="utf-8" />
    <title>Atenção - Petruz</title>
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <link href="https://fonts.googleapis.com/css2?family=Outfit:wght@300;400;600;700&display=swap" rel="stylesheet" />
    <style>
      body {
        font-family: 'Outfit', sans-serif;
        background-color: #0c0516; color: #f3f4f6;
        display: grid; place-items: center; min-height: 100vh; margin: 0; padding: 1.5rem;
      }
      .card {
        background: rgba(26, 15, 42, 0.7); border: 1px solid rgba(239, 68, 68, 0.2);
        backdrop-filter: blur(16px); max-width: 30rem; width: 100%; text-align: center;
        padding: 3rem 2.5rem; border-radius: 1rem; box-shadow: 0 10px 30px rgba(0, 0, 0, 0.5);
      }
      .circle {
        width: 5rem; height: 5rem; border-radius: 50%; background: rgba(239, 68, 68, 0.15);
        border: 2px solid #ef4444; display: flex; align-items: center; justify-content: center;
        margin: 0 auto 1.5rem;
      }
      .circle svg { width: 2.5rem; height: 2.5rem; color: #ef4444; }
      h1 { font-size: 1.5rem; font-weight: 700; margin: 0 0 1rem; color: #ffffff; }
      p { color: #9ca3af; font-size: 1rem; line-height: 1.5; margin: 0; }
    </style>
  </head>
  <body>
    <div class="card">
      <div class="circle">
        <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="2.5" stroke="currentColor">
          <path stroke-linecap="round" stroke-linejoin="round" d="M12 9v3.75m9-.75a9 9 0 11-18 0 9 9 0 0118 0zm-9 3.75h.008v.008H12v-.008z" />
        </svg>
      </div>
      <h1>Atenção</h1>
      <p>${safeMessage}</p>
    </div>
  </body>
</html>`;
}
