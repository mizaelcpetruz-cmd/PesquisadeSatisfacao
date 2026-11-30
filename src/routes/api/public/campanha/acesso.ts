import { createFileRoute } from "@tanstack/react-router";
import { verifySurveyToken, escapeHtml } from "@/core/security/survey-token";
import { checkSharedRateLimit, getClientIp } from "@/core/security/rate-limiter";
import { withSecurityHeaders as attachSecurityHeaders } from "@/core/security/http-safety";

const withSecurityHeaders = (res: Response) => attachSecurityHeaders(res, { allowScripts: false });
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isAutomatedLinkPreviewBot(request: Request): boolean {
  const purpose = (
    request.headers.get("purpose") ||
    request.headers.get("x-purpose") ||
    request.headers.get("sec-purpose") ||
    request.headers.get("x-moz") ||
    ""
  ).toLowerCase();

  if (purpose.includes("prefetch") || purpose.includes("preview")) {
    return true;
  }

  const ua = (request.headers.get("user-agent") || "").toLowerCase();
  // WhatsApp, Facebook, Telegram, Slack, etc. fetch URLs automatically to generate link preview cards
  if (
    ua.includes("whatsapp") ||
    ua.includes("facebookexternalhit") ||
    ua.includes("facebot") ||
    ua.includes("telegrambot") ||
    ua.includes("twitterbot") ||
    ua.includes("slackbot") ||
    ua.includes("discordbot") ||
    ua.includes("linkedinbot")
  ) {
    return true;
  }

  return false;
}

function parseClickCountFromComment(comment: string | null | undefined): number {
  if (!comment) return 0;
  const match = comment.match(/\[CLIQUES LINK:\s*(\d+)\]/i);
  return match ? parseInt(match[1], 10) || 0 : 0;
}

function buildUpdatedClickComment(
  existingComment: string | null | undefined,
  newCount: number,
  nowFormatted: string,
): string {
  const tag = `[CLIQUES LINK: ${newCount}] Último acesso pelo link em ${nowFormatted}`;
  if (!existingComment || !existingComment.trim()) {
    return tag;
  }
  if (/\[CLIQUES LINK:\s*\d+\][^\n]*/i.test(existingComment)) {
    return existingComment.replace(/\[CLIQUES LINK:\s*\d+\][^\n]*/i, tag);
  }
  return `${tag} | ${existingComment}`;
}

export const Route = createFileRoute("/api/public/campanha/acesso")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const clientIp = getClientIp(request);
        if (!(await checkSharedRateLimit(`campanha_click_${clientIp}`, 60, 60 * 1000))) {
          return withSecurityHeaders(
            new Response("Muitas requisições. Aguarde um momento.", { status: 429 }),
          );
        }

        const url = new URL(request.url);
        const surveyId = (url.searchParams.get("id") || url.searchParams.get("pedido") || "").trim();
        const token = (url.searchParams.get("token") || "").trim();

        if (!surveyId || !UUID_REGEX.test(surveyId) || !verifySurveyToken(surveyId, token)) {
          return withSecurityHeaders(
            new Response(
              renderCampaignPage({
                title: "Link Inválido ou Expirado",
                subtitle: "Não foi possível validar o identificador deste link.",
                clientName: "Cliente",
                isError: true,
              }),
              { status: 403, headers: { "Content-Type": "text/html; charset=utf-8" } },
            ),
          );
        }

        const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

        const { data: survey } = await supabaseAdmin
          .from("surveys")
          .select("id, card_name, contact_name, comment, answered_at, rendered_message")
          .eq("id", surveyId)
          .maybeSingle();

        if (!survey) {
          return withSecurityHeaders(
            new Response(
              renderCampaignPage({
                title: "Mensagem não localizada",
                subtitle: "O registro associado a este link não foi encontrado.",
                clientName: "Cliente",
                isError: true,
              }),
              { status: 404, headers: { "Content-Type": "text/html; charset=utf-8" } },
            ),
          );
        }

        const clientName = survey.contact_name || survey.card_name || "Cliente";

        // Only increment click counter when an actual person opens the link (ignore WhatsApp link preview bots)
        if (!isAutomatedLinkPreviewBot(request)) {
          const currentClicks = parseClickCountFromComment(survey.comment);
          const nextClicks = currentClicks + 1;
          const nowIso = new Date().toISOString();
          const nowFormatted = new Date().toLocaleString("pt-BR", {
            timeZone: "America/Belem",
          });

          const updatedComment = buildUpdatedClickComment(
            survey.comment,
            nextClicks,
            nowFormatted,
          );

          await supabaseAdmin
            .from("surveys")
            .update({
              comment: updatedComment,
              answered_at: survey.answered_at || nowIso,
              updated_at: nowIso,
            })
            .eq("id", survey.id);
        }

        return withSecurityHeaders(
          new Response(
            renderCampaignPage({
              title: "Obrigado pela sua parceria!",
              subtitle:
                "A equipe Petruz agradece a sua atenção e confiança. Conte sempre conosco!",
              clientName,
              isError: false,
            }),
            { status: 200, headers: { "Content-Type": "text/html; charset=utf-8" } },
          ),
        );
      },
    },
  },
});

function renderCampaignPage(opts: {
  title: string;
  subtitle: string;
  clientName: string;
  isError?: boolean;
}): string {
  const safeTitle = escapeHtml(opts.title);
  const safeSubtitle = escapeHtml(opts.subtitle);
  const safeClient = escapeHtml(opts.clientName);

  return `<!doctype html>
<html lang="pt-BR">
  <head>
    <meta charset="utf-8" />
    <title>${safeTitle} - Petruz</title>
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta property="og:title" content="Petruz Conecta — Mensagem Especial" />
    <meta property="og:description" content="Confira nossa mensagem especial para você!" />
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
        background: rgba(26, 15, 42, 0.78);
        border: 1px solid rgba(139, 92, 246, 0.25);
        backdrop-filter: blur(16px);
        max-width: 32rem;
        width: 100%;
        text-align: center;
        padding: 3rem 2.25rem;
        border-radius: 1.25rem;
        box-shadow: 0 12px 34px rgba(0, 0, 0, 0.55);
      }
      .badge {
        display: inline-block;
        background: rgba(139, 92, 246, 0.18);
        color: #c4b5fd;
        font-weight: 600;
        font-size: 0.85rem;
        padding: 0.35rem 0.9rem;
        border-radius: 9999px;
        margin-bottom: 1.25rem;
        border: 1px solid rgba(139, 92, 246, 0.3);
      }
      h1 {
        font-size: 1.75rem;
        font-weight: 700;
        margin: 0 0 0.85rem;
        color: #ffffff;
      }
      p {
        color: #cbd5e1;
        font-size: 1.05rem;
        line-height: 1.6;
        margin: 0;
      }
    </style>
  </head>
  <body>
    <div class="card">
      ${!opts.isError ? `<div class="badge">Olá, ${safeClient}!</div>` : ""}
      <h1>${safeTitle}</h1>
      <p>${safeSubtitle}</p>
    </div>
  </body>
</html>`;
}
