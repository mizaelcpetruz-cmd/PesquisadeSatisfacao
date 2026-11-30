import { createFileRoute } from "@tanstack/react-router";
import { verifySurveyToken, escapeHtml } from "@/core/security/survey-token";
import { checkSharedRateLimit, getClientIp } from "@/core/security/rate-limiter";
import { withSecurityHeaders as attachSecurityHeaders } from "@/core/security/http-safety";

const withSecurityHeaders = (res: Response) => attachSecurityHeaders(res, { allowScripts: false });
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isAutomatedLinkPreviewBot(request: Request): boolean {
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

/**
 * Legacy helper preserved so existing click counters stored in `surveys.comment` remain readable.
 */
export function parseClickCountFromComment(comment: string | null | undefined): number {
  if (!comment) return 0;
  const match = comment.match(/\[CLIQUES LINK:\s*(\d+)\]/i);
  return match ? parseInt(match[1], 10) || 0 : 0;
}

/**
 * Handles a campaign link click request:
 * - Inserts an immutable click event into `campaign_click_events` (recording `survey_id`, `clicked_at`, and `is_automated_preview`).
 * - Never modifies `surveys.comment` or `surveys.answered_at`, preventing race conditions on concurrent clicks.
 */
export async function handleCampaignClickRequest(request: Request): Promise<Response> {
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
    .select("id, card_name, contact_name")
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
  const isAutomatedPreview = isAutomatedLinkPreviewBot(request);
  const userAgent = (request.headers.get("user-agent") || "").slice(0, 500) || null;

  // Item 11: Record click event in dedicated table without touching comment or answered_at
  const { error: clickErr } = await supabaseAdmin.from("campaign_click_events").insert({
    survey_id: survey.id,
    clicked_at: new Date().toISOString(),
    is_automated_preview: isAutomatedPreview,
    user_agent: userAgent,
  });

  if (clickErr) {
    console.error("[campanha/acesso] Erro ao gravar evento de clique:", clickErr.message);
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
}

export const Route = createFileRoute("/api/public/campanha/acesso")({
  server: {
    handlers: {
      GET: async ({ request }) => handleCampaignClickRequest(request),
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
        border: 1px solid rgba(139, 92, 246, 0.35);
        padding: 0.35rem 0.9rem;
        border-radius: 999px;
        font-size: 0.78rem;
        font-weight: 600;
        margin-bottom: 1.25rem;
      }
      h1 {
        font-size: 1.65rem;
        margin: 0 0 0.75rem;
        color: ${opts.isError ? "#fca5a5" : "#ffffff"};
      }
      p {
        color: #d1d5db;
        font-size: 0.98rem;
        line-height: 1.6;
        margin: 0;
      }
    </style>
  </head>
  <body>
    <div class="card">
      <div class="badge">Petruz Fruity • Relacionamento</div>
      <h1>Olá, ${safeClient}!</h1>
      <h2 style="font-size:1.15rem;font-weight:600;margin:0 0 0.75rem;color:#e9d5ff;">${safeTitle}</h2>
      <p>${safeSubtitle}</p>
    </div>
  </body>
</html>`;
}
