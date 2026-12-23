import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { z } from "zod";
import { requireSupabaseAuth, assertRoles } from "@/integrations/supabase/auth-middleware";
import {
  getBaseType,
  getNormalizedCategory,
  getTemplateAudience,
  isTemplateActive,
} from "./types";

const PG_UUID_REGEX =
  /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
const pgUuid = (msg = "ID inválido") => z.string().regex(PG_UUID_REGEX, msg);

const TemplateSchema = z.object({
  name: z.string().trim().min(2, "Nome deve ter no mínimo 2 caracteres"),
  body: z.string().trim().min(5, "Texto da mensagem deve ter no mínimo 5 caracteres"),
  type: z.string().default("inicial"),
  audienceType: z.enum(["customer", "supplier"]).default("customer"),
  minScore: z.number().nullable().optional(),
  maxScore: z.number().nullable().optional(),
  isDefault: z.boolean().default(false),
  active: z.boolean().default(true),
  zenviaTemplateId: z.string().nullable().optional(),
});

function mapToDatabaseType(
  rawType: string,
  name?: string,
  minScore?: number | null,
  maxScore?: number | null,
): "pesquisa" | "resposta_boa" | "resposta_media" | "resposta_ruim" {
  const cat = getNormalizedCategory(rawType, name);

  if (
    cat === "inicial" ||
    cat === "reativacao" ||
    cat === "aniversario_cliente" ||
    cat === "aniversario_empresa" ||
    cat === "pontual"
  ) {
    return "pesquisa";
  }

  if (cat === "sair") {
    return "resposta_ruim";
  }

  const min = minScore ?? 0;
  if (min >= 9) {
    return "resposta_boa";
  }
  if (min >= 7) {
    return "resposta_media";
  }
  return "resposta_ruim";
}

const OPTIONAL_TEMPLATE_COLUMNS = [
  "audience_type",
  "min_score",
  "max_score",
  "zenvia_template_id",
] as const;

async function runWithMissingColumnFallback<T>(
  initialPayload: Record<string, unknown>,
  execute: (
    payload: Record<string, unknown>,
  ) => Promise<{ data?: T | null; error: { code?: string; message?: string } | null }>,
): Promise<{ data?: T | null; error: { code?: string; message?: string } | null }> {
  const payload = { ...initialPayload };
  for (let attempt = 0; attempt <= OPTIONAL_TEMPLATE_COLUMNS.length; attempt += 1) {
    const res = await execute(payload);
    if (!res.error) return res;

    const isMissingColumn =
      res.error.code === "PGRST204" ||
      res.error.code === "42703" ||
      Boolean(res.error.message?.includes("schema cache")) ||
      Boolean(res.error.message?.includes("does not exist"));

    if (!isMissingColumn) return res;

    const missingCol = OPTIONAL_TEMPLATE_COLUMNS.find(
      (col) => col in payload && res.error?.message?.includes(col),
    );
    if (!missingCol) return res;

    delete payload[missingCol];
  }
  return execute(payload);
}

export const createMessageTemplate = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((input: unknown) => TemplateSchema.parse(input))
  .handler(async ({ data, context }) => {
    await assertRoles(context, ["admin", "operador"]);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    const dbType = mapToDatabaseType(
      data.type,
      data.name,
      data.minScore,
      data.maxScore,
    );
    const persistedType = data.active ? dbType : `inactive:${dbType}`;

    if (data.isDefault) {
      await supabaseAdmin
        .from("message_templates")
        .update({ is_default: false })
        .eq("type", dbType);
    }

    const isInitialOutbound = dbType === "pesquisa";
    const isInterval = getNormalizedCategory(data.type, data.name) === "intervalo";
    const insertPayload: Record<string, unknown> = {
      name: data.name,
      body: data.body,
      type: persistedType,
      audience_type: data.audienceType,
      min_score: isInterval ? data.minScore ?? 0 : null,
      max_score: isInterval ? data.maxScore ?? 10 : null,
      is_default: data.isDefault,
      zenvia_template_id: isInitialOutbound ? data.zenviaTemplateId || null : null,
    };

    const insertRes = await runWithMissingColumnFallback<{ id: string }>(
      insertPayload,
      async (payload) =>
        supabaseAdmin
          .from("message_templates")
          .insert(payload as never)
          .select("id")
          .single(),
    );

    if (insertRes.error || !insertRes.data) {
      throw new Error(insertRes.error?.message || "Erro ao criar modelo.");
    }
    return { ok: true, id: insertRes.data.id };
  });

export const updateMessageTemplate = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((input: unknown) =>
    TemplateSchema.extend({
      id: pgUuid("ID inválido"),
    }).parse(input),
  )
  .handler(async ({ data, context }) => {
    await assertRoles(context, ["admin", "operador"]);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    const dbType = mapToDatabaseType(
      data.type,
      data.name,
      data.minScore,
      data.maxScore,
    );
    const persistedType = data.active ? dbType : `inactive:${dbType}`;

    if (data.isDefault) {
      await supabaseAdmin
        .from("message_templates")
        .update({ is_default: false })
        .eq("type", dbType)
        .neq("id", data.id);
    }

    const isInitialOutbound = dbType === "pesquisa";
    const isInterval = getNormalizedCategory(data.type, data.name) === "intervalo";
    const updatePayload: Record<string, unknown> = {
      name: data.name,
      body: data.body,
      type: persistedType,
      audience_type: data.audienceType,
      min_score: isInterval ? data.minScore ?? 0 : null,
      max_score: isInterval ? data.maxScore ?? 10 : null,
      is_default: data.isDefault,
      zenvia_template_id: isInitialOutbound ? data.zenviaTemplateId || null : null,
    };

    const { error } = await runWithMissingColumnFallback(updatePayload, async (payload) =>
      supabaseAdmin
        .from("message_templates")
        .update(payload as never)
        .eq("id", data.id),
    );

    if (error) throw new Error(error.message);
    return { ok: true };
  });

export const toggleTemplateActive = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((input: unknown) =>
    z
      .object({
        id: pgUuid("ID inválido"),
        active: z.boolean(),
      })
      .parse(input),
  )
  .handler(async ({ data, context }) => {
    await assertRoles(context, ["admin", "operador"]);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    const { data: template, error: queryError } = await supabaseAdmin
      .from("message_templates")
      .select("type")
      .eq("id", data.id)
      .maybeSingle();
    if (queryError || !template) throw new Error("Modelo de mensagem não encontrado.");

    const baseType = getBaseType(template.type);
    const nextType = data.active ? baseType : `inactive:${baseType}`;
    const { error } = await supabaseAdmin
      .from("message_templates")
      .update({ type: nextType })
      .eq("id", data.id);

    if (error) throw new Error(error.message);
    return { ok: true, active: data.active };
  });

export const deleteMessageTemplate = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((input: unknown) =>
    z
      .object({
        id: pgUuid("ID inválido"),
      })
      .parse(input),
  )
  .handler(async ({ data, context }) => {
    await assertRoles(context, ["admin", "operador"]);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    const { error } = await supabaseAdmin.from("message_templates").delete().eq("id", data.id);
    if (error) throw new Error(error.message);
    return { ok: true };
  });

export const listZenviaTemplates = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    await assertRoles(context, ["admin", "operador"]);
    const { getZenviaConfig } = await import("@/core/config/zenvia.config");
    const zenvia = getZenviaConfig();
    if (!zenvia.token) return [];

    try {
      const res = await fetch("https://api.zenvia.com/v2/templates", {
        headers: {
          "X-API-TOKEN": zenvia.token,
        },
      });
      if (!res.ok) return [];
      const json = (await res.json()) as Array<{
        id: string;
        name: string;
        status?: string;
        text?: string;
        fields?: string[];
        components?:
          | Array<{
              type: string;
              text?: string;
              buttons?: Array<{ type?: string; text?: string; payload?: string }>;
            }>
          | {
              header?: { type?: string; text?: string };
              body?: { type?: string; text?: string };
              footer?: { type?: string; text?: string };
              buttons?: {
                type?: string;
                items?: Array<{ type?: string; text?: string; payload?: string }>;
              };
            };
      }>;
      if (!Array.isArray(json)) return [];

      return json
        .filter((t) => !t.status || t.status.toUpperCase() === "APPROVED")
        .map((t) => {
          let bodyText = t.text || "";
          let buttons: Array<{ type: string; text: string; payload?: string }> = [];

          if (Array.isArray(t.components)) {
            const bodyComponent = t.components.find((c) => c.type === "BODY");
            const buttonsComponent = t.components.find((c) => c.type === "BUTTONS");
            if (bodyComponent?.text) bodyText = bodyComponent.text;
            if (Array.isArray(buttonsComponent?.buttons)) {
              buttons = buttonsComponent.buttons.map((b) => ({
                type: String(b.type || "QUICK_REPLY"),
                text: String(b.text || ""),
                ...(b.payload ? { payload: String(b.payload) } : {}),
              }));
            }
          } else if (t.components && typeof t.components === "object") {
            if (t.components.body?.text) bodyText = t.components.body.text;
            if (Array.isArray(t.components.buttons?.items)) {
              buttons = t.components.buttons.items.map((b) => ({
                type: String(b.type || "QUICK_REPLY"),
                text: String(b.text || ""),
                ...(b.payload ? { payload: String(b.payload) } : {}),
              }));
            }
          }

          const fields = Array.isArray(t.fields) ? t.fields.map(String) : [];

          return {
            id: t.id,
            name: t.name,
            text: bodyText,
            fields,
            buttons,
          };
        });
    } catch (err) {
      console.warn("[Zenvia] Erro ao listar templates aprovados:", err);
      return [];
    }
  });

const SequenceQuestionItemSchema = z.object({
  key: z.string().trim().min(1),
  label: z.string().trim().min(2, "O título no painel deve ter no mínimo 2 caracteres").max(80),
  text: z.string().trim().min(5, "O texto da pergunta deve ter no mínimo 5 caracteres").max(500),
});

const SurveySequenceConfigSchema = z.object({
  questions: z
    .array(SequenceQuestionItemSchema)
    .min(1, "Deve existir pelo menos 1 pergunta.")
    .max(10, "Permitido no máximo 10 perguntas."),
  scaleHint: z.string().trim().min(5, "A orientação da escala deve ter no mínimo 5 caracteres").max(400),
  commentRequest: z.string().trim().min(5, "O pedido de comentário deve ter no mínimo 5 caracteres").max(800),
  thanksPositive: z.string().trim().min(5, "A mensagem de agradecimento positivo deve ter no mínimo 5 caracteres").max(800),
  thanksImprove: z.string().trim().min(5, "A mensagem de agradecimento pós-comentário deve ter no mínimo 5 caracteres").max(800),
});

export const getSurveySequenceConfig = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((input: unknown) =>
    z
      .object({
        audience: z.enum(["customer", "supplier"]).default("customer"),
      })
      .optional()
      .default({ audience: "customer" })
      .parse(input),
  )
  .handler(async ({ data, context }) => {
    await assertRoles(context, ["admin", "operador"]);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { extractSurveySequenceConfig } = await import("@/features/surveys/sequence");

    const { data: row, error } = await supabaseAdmin
      .from("app_settings")
      .select("*")
      .eq("id", 1)
      .maybeSingle();

    if (error) throw new Error(error.message);
    return extractSurveySequenceConfig(
      (row ?? null) as Record<string, unknown> | null,
      data.audience,
    );
  });

export const saveSurveySequenceConfig = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((input: unknown) =>
    SurveySequenceConfigSchema.extend({
      audience: z.enum(["customer", "supplier"]).default("customer"),
    }).parse(input),
  )
  .handler(async ({ data, context }) => {
    await assertRoles(context, ["admin", "operador"]);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { normalizeSurveySequenceConfig } = await import("@/features/surveys/sequence");

    const normalized = normalizeSurveySequenceConfig(data);
    const metaKey =
      data.audience === "supplier" ? "supplier_survey_sequence_config" : "survey_sequence_config";

    const { data: existingSettings } = await supabaseAdmin
      .from("app_settings")
      .select("custom_subgroups")
      .eq("id", 1)
      .maybeSingle();

    const existingRawCustom = Array.isArray(existingSettings?.custom_subgroups)
      ? (existingSettings.custom_subgroups as Array<Record<string, unknown>>)
      : [];

    const updatedCustomSubgroups = [
      ...existingRawCustom.filter((item) => item?.__meta !== metaKey),
      {
        __meta: metaKey,
        ...normalized,
      },
    ];

    const fullPayload: Record<string, unknown> = {
      custom_subgroups: updatedCustomSubgroups,
      updated_at: new Date().toISOString(),
    };
    if (data.audience === "customer") {
      fullPayload.survey_sequence_config = normalized;
    }

    let { error } = await supabaseAdmin
      .from("app_settings")
      .update(fullPayload as never)
      .eq("id", 1);

    // Fallback caso a coluna survey_sequence_config ainda não tenha sido migrada no banco
    if (error && (error.code === "PGRST204" || error.code === "42703" || error.message?.includes("survey_sequence_config"))) {
      delete fullPayload.survey_sequence_config;
      const retry = await supabaseAdmin
        .from("app_settings")
        .update(fullPayload as never)
        .eq("id", 1);
      error = retry.error;
    }

    if (error) throw new Error(error.message);
    return { ok: true, config: normalized };
  });

export const ensureSequenceGreetingTemplate = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((input: unknown) =>
    z
      .object({
        audience: z.enum(["customer", "supplier"]).default("customer"),
      })
      .optional()
      .default({ audience: "customer" })
      .parse(input),
  )
  .handler(async ({ data, context }) => {
    await assertRoles(context, ["admin", "operador"]);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const {
      DEFAULT_SEQUENCE_GREETING_ID,
      DEFAULT_SEQUENCE_GREETING_NAME,
      DEFAULT_SEQUENCE_GREETING_BODY,
      DEFAULT_SUPPLIER_GREETING_ID,
      DEFAULT_SUPPLIER_GREETING_NAME,
      DEFAULT_SUPPLIER_GREETING_BODY,
      isSequenceTemplate,
    } = await import("@/features/surveys/sequence");

    const { data: existingList } = await supabaseAdmin
      .from("message_templates")
      .select("*");

    const existing = (existingList ?? []).find(
      (t) =>
        isSequenceTemplate(t.name) &&
        getTemplateAudience(t as { audience_type?: string | null; name?: string | null; type?: string | null }) ===
          data.audience,
    );
    if (existing) {
      return { ok: true, id: existing.id, created: false };
    }

    const isSupplier = data.audience === "supplier";
    const insertPayload: Record<string, unknown> = {
      id: isSupplier ? DEFAULT_SUPPLIER_GREETING_ID : DEFAULT_SEQUENCE_GREETING_ID,
      name: isSupplier ? DEFAULT_SUPPLIER_GREETING_NAME : DEFAULT_SEQUENCE_GREETING_NAME,
      body: isSupplier ? DEFAULT_SUPPLIER_GREETING_BODY : DEFAULT_SEQUENCE_GREETING_BODY,
      type: "pesquisa",
      audience_type: data.audience,
      is_default: isSupplier,
    };

    const res = await runWithMissingColumnFallback<{ id: string }>(
      insertPayload,
      async (payload) =>
        supabaseAdmin
          .from("message_templates")
          .insert(payload as never)
          .select("id")
          .single(),
    );

    if (res.error || !res.data) {
      throw new Error(res.error?.message || "Erro ao criar modelo de saudação.");
    }
    return { ok: true, id: res.data.id, created: true };
  });

const TestDispatchSchema = z.object({
  kind: z.enum(["nps", "nps_fornecedor", "aniversario", "campanha", "sair"]),
  templateId: pgUuid("ID de modelo inválido").optional().nullable(),
  phone: z.string().trim().min(8, "Informe um número de WhatsApp válido com DDD."),
  contactName: z.string().trim().max(120).optional(),
  companyName: z.string().trim().max(120).optional(),
  docNum: z.string().trim().max(30).optional(),
  npsMode: z.enum(["full_flow", "question"]).default("full_flow"),
  questionNumber: z.number().int().min(1).max(10).optional(),
});

/**
 * Sends a real WhatsApp test message to an operator-provided phone number for any of the 4 message types
 * (NPS full flow or specific question, Aniversário, Outras Campanhas, Descadastro).
 * Runs in `test` environment and never touches SAP Business Partners.
 */
export const sendTestWhatsAppDispatch = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((input: unknown) => TestDispatchSchema.parse(input))
  .handler(async ({ data, context }) => {
    await assertRoles(context, ["admin", "operador"]);
    const { userId } = context;

    const { checkSharedRateLimit } = await import("@/core/security/rate-limiter");
    if (!(await checkSharedRateLimit(`user_test_dispatch_${userId}`, 20, 5 * 60 * 1000))) {
      throw new Error("Limite de disparos de teste atingido. Aguarde alguns minutos.");
    }

    const { validateAndFormatE164Mobile } = await import("@/core/utils/phone.utils");
    const phoneValidation = validateAndFormatE164Mobile(data.phone);
    if (!phoneValidation.valid || !phoneValidation.e164) {
      throw new Error(
        phoneValidation.error ||
          "Número de celular inválido. Informe DDD + 9 dígitos (ex: 91988887777).",
      );
    }
    const recipientPhone = phoneValidation.e164;

    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const {
      sendWhatsAppTemplate,
      sendWhatsAppText,
      buildTemplateVariables,
      renderTemplate,
    } = await import("@/integrations/zenvia/zenvia.server");
    const { getBrazilDateString, formatLocalizedDate } = await import("@/core/utils/date.utils");
    const { getSafeBaseUrl } = await import("@/core/config/env.server");
    const {
      DEFAULT_SEQUENCE_GREETING_ID,
      DEFAULT_SEQUENCE_GREETING_NAME,
      DEFAULT_SEQUENCE_GREETING_BODY,
      extractSurveySequenceConfig,
      formatSequenceQuestionMessage,
      isSequenceTemplate,
    } = await import("@/features/surveys/sequence");

    const contactName = data.contactName?.trim() || "Maria";
    const companyName =
      data.companyName?.trim() ||
      (data.kind === "nps_fornecedor" ? "Fornecedor Exemplo Ltda" : "Supermercado Exemplo");
    const parsedDocNum = Number((data.docNum || "12345").replace(/\D/g, "")) || 12345;
    const todayIso = getBrazilDateString();
    const formattedDate = formatLocalizedDate(todayIso);
    const baseUrl = getSafeBaseUrl(getRequest());

    // Caso 1: Testar uma pergunta específica das perguntas do NPS (Cliente ou Fornecedor)
    if ((data.kind === "nps" || data.kind === "nps_fornecedor") && data.npsMode === "question") {
      const { data: settingsRow } = await supabaseAdmin
        .from("app_settings")
        .select("*")
        .eq("id", 1)
        .maybeSingle();

      const testAudience = data.kind === "nps_fornecedor" ? "supplier" : "customer";
      const config = extractSurveySequenceConfig(
        (settingsRow ?? null) as Record<string, unknown> | null,
        testAudience,
      );
      const qNum = data.questionNumber ?? 1;
      const questionText = formatSequenceQuestionMessage(qNum, config);

      const zenviaRes = await sendWhatsAppText({
        to: recipientPhone,
        text: questionText,
      });

      await supabaseAdmin.from("system_logs").insert({
        level: "info",
        category: "test_dispatch",
        message: `Disparo de teste (NPS Pergunta ${qNum}/6) enviado para ${recipientPhone}.`,
        user_id: userId,
        details: JSON.stringify({
          kind: "nps",
          npsMode: "question",
          questionNumber: qNum,
          zenviaMessageId: zenviaRes.id,
        }),
      });

      return {
        ok: true,
        phone: recipientPhone,
        zenviaMessageId: zenviaRes.id,
        channelMode: "text" as const,
        renderedMessage: questionText,
        interactiveSequenceReady: false,
      };
    }

    // Carregar modelos existentes para localizar o template certo
    const { data: allTemplates, error: tplErr } = await supabaseAdmin
      .from("message_templates")
      .select("*");

    if (tplErr) throw new Error(`Erro ao carregar modelos: ${tplErr.message}`);
    const templatesList = (allTemplates ?? []) as Array<{
      id: string;
      name: string;
      body: string;
      type?: string | null;
      audience_type?: string | null;
      is_default: boolean;
      zenvia_template_id?: string | null;
    }>;

    const matchesKind = (t: { type?: string | null; name?: string | null; audience_type?: string | null }) => {
      const audience = getTemplateAudience(t);
      const cat = getNormalizedCategory(t.type, t.name);
      if (data.kind === "nps_fornecedor") {
        return audience === "supplier" && cat === "inicial";
      }
      if (data.kind === "nps") {
        return audience === "customer" && (isSequenceTemplate(t.name) || cat === "inicial");
      }
      if (data.kind === "aniversario") {
        return cat === "aniversario_cliente" || cat === "aniversario_empresa";
      }
      if (data.kind === "campanha") {
        return cat === "pontual" || cat === "reativacao";
      }
      return audience === "customer" && cat === "sair";
    };

    let selectedTemplate = data.templateId
      ? templatesList.find((t) => t.id === data.templateId) ?? null
      : null;

    if (!selectedTemplate) {
      const candidates = templatesList.filter((t) => isTemplateActive(t) && matchesKind(t));
      if (data.kind === "nps" || data.kind === "nps_fornecedor") {
        selectedTemplate =
          candidates.find((t) => isSequenceTemplate(t.name)) ||
          candidates.find((t) => t.is_default) ||
          candidates[0] ||
          null;
      } else {
        selectedTemplate = candidates.find((t) => t.is_default) || candidates[0] || null;
      }
    }

    // Caso 2: Descadastro (SAIR)
    if (data.kind === "sair") {
      const defaultOptOutText =
        "Você foi descadastrado com sucesso das nossas mensagens. Agradecemos sua atenção e parceria! Caso deseje voltar a receber no futuro, fale conosco.";
      const bodyToSend = selectedTemplate?.body || defaultOptOutText;

      const zenviaRes = await sendWhatsAppText({
        to: recipientPhone,
        text: bodyToSend,
      });

      await supabaseAdmin.from("system_logs").insert({
        level: "info",
        category: "test_dispatch",
        message: `Disparo de teste (Descadastro) enviado para ${recipientPhone}.`,
        user_id: userId,
        details: JSON.stringify({
          kind: "sair",
          templateId: selectedTemplate?.id ?? null,
          zenviaMessageId: zenviaRes.id,
        }),
      });

      return {
        ok: true,
        phone: recipientPhone,
        zenviaMessageId: zenviaRes.id,
        channelMode: "text" as const,
        renderedMessage: bodyToSend,
        interactiveSequenceReady: false,
      };
    }

    // Para NPS (Cliente ou Fornecedor), garantir que exista um modelo de saudação [6 PERGUNTAS] para que o webhook conduza a sequência ao responder OK/Começar
    if ((data.kind === "nps" || data.kind === "nps_fornecedor") && !selectedTemplate) {
      const isSupplierAuto = data.kind === "nps_fornecedor";
      const {
        DEFAULT_SUPPLIER_GREETING_ID,
        DEFAULT_SUPPLIER_GREETING_NAME,
        DEFAULT_SUPPLIER_GREETING_BODY,
      } = await import("@/features/surveys/sequence");
      const autoPayload: Record<string, unknown> = {
        id: isSupplierAuto ? DEFAULT_SUPPLIER_GREETING_ID : DEFAULT_SEQUENCE_GREETING_ID,
        name: isSupplierAuto ? DEFAULT_SUPPLIER_GREETING_NAME : DEFAULT_SEQUENCE_GREETING_NAME,
        body: isSupplierAuto ? DEFAULT_SUPPLIER_GREETING_BODY : DEFAULT_SEQUENCE_GREETING_BODY,
        type: "pesquisa",
        audience_type: isSupplierAuto ? "supplier" : "customer",
        is_default: isSupplierAuto,
      };
      const createdRes = await runWithMissingColumnFallback<{
        id: string;
        name: string;
        body: string;
        type: string;
        is_default: boolean;
        zenvia_template_id: string | null;
      }>(autoPayload, async (payload) =>
        supabaseAdmin
          .from("message_templates")
          .insert(payload as never)
          .select("id, name, body, type, is_default, zenvia_template_id")
          .single(),
      );

      if (createdRes.error || !createdRes.data) {
        throw new Error(
          `Não foi possível preparar a saudação padrão do NPS: ${createdRes.error?.message || "erro desconhecido"}`,
        );
      }
      selectedTemplate = createdRes.data;
    }

    if (!selectedTemplate) {
      const label =
        data.kind === "nps_fornecedor"
          ? "NPS Fornecedor"
          : data.kind === "aniversario"
            ? "Aniversário"
            : "Outras Campanhas";
      throw new Error(
        `Nenhum modelo ativo de "${label}" foi encontrado. Crie um modelo nessa aba antes de testar o envio.`,
      );
    }

    // Registrar disparo no ambiente 'test' para permitir:
    // - No NPS Cliente: responder OK no WhatsApp e percorrer as perguntas reais pelo webhook
    // - No NPS Fornecedor: responder nota de 0 a 10 pelo webhook
    // - Em Aniversário/Campanhas: gerar link rastreável {{link_interacao}} funcional
    const isSupplierTest = data.kind === "nps_fornecedor";
    const dispatchCategory = isSupplierTest
      ? "nps_supplier"
      : data.kind === "nps"
        ? "nps"
        : data.kind === "aniversario"
          ? "birthday"
          : "campaigns";

    const initialVars = buildTemplateVariables({
      contactName,
      cardName: companyName,
      docNum: data.kind === "nps" || isSupplierTest ? parsedDocNum : null,
      formattedDate,
      salespersonName: "Teste Petruz",
      baseUrl,
    });
    const initialRendered = renderTemplate(selectedTemplate.body, initialVars);

    let testSurveyId: string | null = null;
    const baseInsertPayload: Record<string, unknown> = {
      sap_doc_entry: null,
      sap_doc_num: data.kind === "nps" || isSupplierTest ? parsedDocNum : null,
      card_code: isSupplierTest ? "TESTE_FORNECEDOR" : "TESTE",
      card_name: companyName,
      contact_name: contactName,
      phone: recipientPhone,
      invoice_date: data.kind === "nps" || isSupplierTest ? todayIso : null,
      invoice_total: null,
      template_id: selectedTemplate.id,
      rendered_message: initialRendered,
      created_by: userId,
      status: "pending",
      environment: "test",
      dispatch_category: dispatchCategory,
      audience_type: isSupplierTest ? "supplier" : "customer",
      dispatch_date: todayIso,
      schedule_id: null,
    };

    let insertRes = await supabaseAdmin
      .from("surveys")
      .insert(baseInsertPayload as never)
      .select("id")
      .single();

    if (
      insertRes.error &&
      (insertRes.error.code === "PGRST204" ||
        insertRes.error.code === "42703" ||
        insertRes.error.code === "23502" ||
        insertRes.error.code === "23514" ||
        insertRes.error.message?.includes("surveys_dispatch_category_check"))
    ) {
      const fallbackPayload: Record<string, unknown> = {
        sap_doc_entry: -Math.floor(Date.now() / 1000),
        sap_doc_num: data.kind === "nps" || isSupplierTest ? parsedDocNum : null,
        card_code: isSupplierTest ? "TESTE_FORNECEDOR" : "TESTE",
        card_name: companyName,
        contact_name: contactName,
        phone: recipientPhone,
        invoice_date: data.kind === "nps" || isSupplierTest ? todayIso : null,
        template_id: selectedTemplate.id,
        rendered_message: initialRendered,
        created_by: userId,
        status: "pending",
        environment: "test",
      };
      insertRes = await supabaseAdmin
        .from("surveys")
        .insert(fallbackPayload as never)
        .select("id")
        .single();
    }

    if (insertRes.error) {
      console.error(
        `[TestDispatch] Falha ao registrar pesquisa de teste (${data.kind}):`,
        insertRes.error.code,
        insertRes.error.message,
      );
    } else if (insertRes.data?.id) {
      testSurveyId = insertRes.data.id;
    }

    const completeVars = buildTemplateVariables({
      contactName,
      cardName: companyName,
      docNum: data.kind === "nps" || isSupplierTest ? parsedDocNum : null,
      formattedDate,
      salespersonName: "Teste Petruz",
      surveyId: testSurveyId,
      baseUrl,
    });
    const renderedMessage = renderTemplate(selectedTemplate.body, completeVars);
    const sanitizedMensagem = renderedMessage.replace(/[\r\n\t]+/g, " ").replace(/ {2,}/g, " ").trim();
    const templateFields = {
      ...completeVars,
      ...(sanitizedMensagem ? { mensagem: sanitizedMensagem } : {}),
    };

    const channelMode: "template" | "text" = selectedTemplate.zenvia_template_id
      ? "template"
      : "text";

    let zenviaMessageId = "";
    try {
      if (selectedTemplate.zenvia_template_id) {
        const res = await sendWhatsAppTemplate({
          to: recipientPhone,
          templateId: selectedTemplate.zenvia_template_id,
          fields: templateFields,
        });
        zenviaMessageId = res.id;
      } else {
        const res = await sendWhatsAppText({
          to: recipientPhone,
          text: renderedMessage,
        });
        zenviaMessageId = res.id;
      }
    } catch (sendErr: unknown) {
      const errMsg = sendErr instanceof Error ? sendErr.message : String(sendErr);
      if (testSurveyId) {
        await supabaseAdmin
          .from("surveys")
          .update({
            status: "failed",
            error_message: errMsg,
          })
          .eq("id", testSurveyId);
      }
      throw new Error(errMsg);
    }

    if (testSurveyId) {
      await supabaseAdmin
        .from("surveys")
        .update({
          status: "sent",
          zenvia_message_id: zenviaMessageId,
          rendered_message: renderedMessage,
          sent_at: new Date().toISOString(),
          error_message: null,
        })
        .eq("id", testSurveyId);
    }

    await supabaseAdmin.from("system_logs").insert({
      level: "info",
      category: "test_dispatch",
      message: `Disparo de teste (${data.kind}) enviado para ${recipientPhone} via ${channelMode}.`,
      user_id: userId,
      details: JSON.stringify({
        kind: data.kind,
        templateId: selectedTemplate.id,
        templateName: selectedTemplate.name,
        channelMode,
        zenviaMessageId,
        testSurveyId,
      }),
    });

    return {
      ok: true,
      phone: recipientPhone,
      zenviaMessageId,
      channelMode,
      renderedMessage,
      templateId: selectedTemplate.id,
      templateName: selectedTemplate.name,
      zenviaTemplateId: selectedTemplate.zenvia_template_id ?? null,
      testSurveyId,
      dispatchedAt: new Date().toISOString(),
      interactiveSequenceReady:
        (data.kind === "nps" || isSupplierTest) &&
        Boolean(testSurveyId) &&
        isSequenceTemplate(selectedTemplate.name),
    };
  });

export interface NpsButtonValidationState {
  zenviaTemplateId: string | null;
  startRecognizedAt: string | null;
  sairRecognizedAt: string | null;
}

export const getNpsButtonValidationStatus = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }): Promise<NpsButtonValidationState> => {
    await assertRoles(context, ["admin", "operador"]);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    const { data: settingsRow } = await supabaseAdmin
      .from("app_settings")
      .select("custom_subgroups")
      .eq("id", 1)
      .maybeSingle();

    const rawCustom = Array.isArray(settingsRow?.custom_subgroups)
      ? (settingsRow.custom_subgroups as Array<Record<string, unknown>>)
      : [];
    const entry = rawCustom.find((item) => item?.__meta === "nps_button_validation");

    return {
      zenviaTemplateId:
        typeof entry?.zenviaTemplateId === "string" ? entry.zenviaTemplateId : null,
      startRecognizedAt:
        typeof entry?.startRecognizedAt === "string" ? entry.startRecognizedAt : null,
      sairRecognizedAt:
        typeof entry?.sairRecognizedAt === "string" ? entry.sairRecognizedAt : null,
    };
  });

const CheckButtonStatusSchema = z.object({
  phone: z.string().trim().min(8),
  sinceIso: z.string().trim().min(10),
  testSurveyId: z.string().trim().optional().nullable(),
  zenviaTemplateId: z.string().trim().optional().nullable(),
});

export const checkTestDispatchButtonStatus = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((input: unknown) => CheckButtonStatusSchema.parse(input))
  .handler(async ({ data, context }) => {
    await assertRoles(context, ["admin", "operador"]);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { validateAndFormatE164Mobile, isOptOutCommand } = await import(
      "@/core/utils/phone.utils"
    );
    const { isSequenceStartButtonPayload } = await import("@/features/surveys/sequence");

    const phoneValidation = validateAndFormatE164Mobile(data.phone);
    const digits = (phoneValidation.e164 || data.phone).replace(/\D+/g, "");
    const phoneCandidates = Array.from(
      new Set([
        digits,
        `+${digits}`,
        digits.startsWith("55") ? digits.slice(2) : `55${digits}`,
      ]),
    );

    const { data: responses } = await supabaseAdmin
      .from("survey_responses")
      .select("raw_text, payload, created_at")
      .in("phone", phoneCandidates)
      .gte("created_at", data.sinceIso)
      .order("created_at", { ascending: false })
      .limit(30);

    let surveyRow: { survey_step?: number | null; comment?: string | null; status?: string | null } | null =
      null;
    if (data.testSurveyId) {
      const { data: sRow } = await supabaseAdmin
        .from("surveys")
        .select("survey_step, comment, status")
        .eq("id", data.testSurveyId)
        .maybeSingle();
      surveyRow = sRow;
    }

    let startRecognized = Boolean(surveyRow && (surveyRow.survey_step ?? 0) >= 1 && !surveyRow.comment?.includes("OPT-OUT"));
    let startDetail: string | null = null;
    let sairRecognized = Boolean(surveyRow?.comment?.includes("OPT-OUT"));
    let sairDetail: string | null = null;

    for (const r of responses ?? []) {
      const p = (r.payload ?? {}) as Record<string, unknown>;
      const btnPayload = typeof p.buttonPayload === "string" ? p.buttonPayload : "";
      const rawText = (r.raw_text || "").trim();
      const norm = rawText
        .toLowerCase()
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "");

      if (
        !startDetail &&
        (isSequenceStartButtonPayload(btnPayload) ||
          /^(ok|okay|sim|comecar|iniciar)\b/.test(norm))
      ) {
        startRecognized = true;
        startDetail = btnPayload
          ? `Recebido "${rawText}" (payload: ${btnPayload})`
          : `Recebido texto "${rawText}"`;
      }

      if (
        !sairDetail &&
        (isOptOutCommand(rawText) ||
          (btnPayload && isOptOutCommand(btnPayload.replace(/[_-]+/g, " "))))
      ) {
        sairRecognized = true;
        sairDetail = btnPayload
          ? `Recebido "${rawText}" (payload: ${btnPayload})`
          : `Recebido texto "${rawText}"`;
      }
    }

    // Persistir validação reconhecida em app_settings para exibir indicador na tela da Saudação
    if (startRecognized || sairRecognized) {
      const { data: settingsRow } = await supabaseAdmin
        .from("app_settings")
        .select("custom_subgroups")
        .eq("id", 1)
        .maybeSingle();

      const rawCustom = Array.isArray(settingsRow?.custom_subgroups)
        ? (settingsRow.custom_subgroups as Array<Record<string, unknown>>)
        : [];
      const prevEntry = rawCustom.find((item) => item?.__meta === "nps_button_validation");
      const nowIso = new Date().toISOString();
      const sameTpl =
        !data.zenviaTemplateId || prevEntry?.zenviaTemplateId === data.zenviaTemplateId;

      const updatedEntry = {
        __meta: "nps_button_validation",
        zenviaTemplateId: data.zenviaTemplateId ?? prevEntry?.zenviaTemplateId ?? null,
        startRecognizedAt: startRecognized
          ? (sameTpl && typeof prevEntry?.startRecognizedAt === "string"
              ? prevEntry.startRecognizedAt
              : nowIso)
          : sameTpl
            ? (prevEntry?.startRecognizedAt ?? null)
            : null,
        sairRecognizedAt: sairRecognized
          ? (sameTpl && typeof prevEntry?.sairRecognizedAt === "string"
              ? prevEntry.sairRecognizedAt
              : nowIso)
          : sameTpl
            ? (prevEntry?.sairRecognizedAt ?? null)
            : null,
      };

      const nextCustom = [
        ...rawCustom.filter((item) => item?.__meta !== "nps_button_validation"),
        updatedEntry,
      ];

      await supabaseAdmin
        .from("app_settings")
        .update({ custom_subgroups: nextCustom as never })
        .eq("id", 1);
    }

    return {
      startRecognized,
      startDetail,
      sairRecognized,
      sairDetail,
      surveyStep: surveyRow?.survey_step ?? 0,
      checkedCount: (responses ?? []).length,
    };
  });
