import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth, assertRoles } from "@/integrations/supabase/auth-middleware";
import {
  getNormalizedCategory,
  getTemplateAudience,
  isTemplateActive,
} from "@/features/templates/types";

const PG_UUID_REGEX =
  /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
const pgUuid = (msg = "ID inválido") => z.string().regex(PG_UUID_REGEX, msg);

const ScheduleCreateSchema = z.object({
  name: z.string().trim().min(2, "Nome deve ter no mínimo 2 caracteres"),
  period: z
    .string()
    .trim()
    .refine(
      (value) =>
        ["yesterday", "day", "today", "week"].includes(value) ||
        /^week:[1-5]$/.test(value) ||
        value === "month" ||
        /^month:(?:[1-9]|[12]\d|3[01])$/.test(value) ||
        [
          "supplier:yesterday",
          "supplier:day",
          "supplier:today",
          "supplier:week",
          "supplier:month",
        ].includes(value) ||
        /^supplier:week:[1-5]$/.test(value) ||
        /^supplier:month:(?:[1-9]|[12]\d|3[01])$/.test(value) ||
        /^rel:winback:(?:[3-9]\d|[1-6]\d\d|7[0-2]\d|730)$/.test(value) ||
        ["rel:customer_birthday", "rel:company_anniversary", "rel:one_off"].includes(value),
      "Tipo ou período de agendamento inválido.",
    ),
  templateId: pgUuid("Selecione um modelo válido"),
  audienceCardCodes: z
    .array(
      z
        .string()
        .trim()
        .min(1)
        .max(120)
        .refine(
          (val) =>
            val.startsWith("EXCLUDE_GROUP:") ||
            val.startsWith("EXCLUDE_SUBGROUP:") ||
            /^[A-Za-z0-9._-]{1,50}$/.test(val),
          "Filtro ou CardCode inválido.",
        ),
    )
    .max(1000)
    .optional()
    .default([]),
  maxDispatchesPerRun: z.number().int().min(1).max(5000).nullable().optional(),
  previewConfirmed: z.boolean().optional(),
  runTime: z
    .string()
    .regex(/^\d{2}:\d{2}$/, "Horário inválido (formato HH:MM)")
    .refine((val) => val >= "08:00" && val <= "18:00", {
      message: "O horário deve ser estritamente em horário comercial (entre 08:00 e 18:00).",
    }),
});

export const previewOneOffCampaign = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((input: unknown) =>
    z
      .object({
        audienceCardCodes: z
          .array(z.string().trim().min(1).max(120))
          .max(1000, "Máximo de 1000 filtros/CardCodes por prévia.")
          .optional()
          .default([]),
      })
      .parse(input),
  )
  .handler(async ({ data, context }) => {
    await assertRoles(context, ["admin", "operador"]);
    const { RelationshipProcessorService } = await import(
      "@/server/services/relationship-processor.service"
    );
    return await RelationshipProcessorService.previewOneOffCampaign(data.audienceCardCodes);
  });

export const createSchedule = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((input: unknown) => ScheduleCreateSchema.parse(input))
  .handler(async ({ data, context }) => {
    await assertRoles(context, ["admin", "operador"]);

    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    const { data: template, error: templateError } = await supabaseAdmin
      .from("message_templates")
      .select("id, name, type")
      .eq("id", data.templateId)
      .maybeSingle();
    if (templateError || !template) throw new Error("Modelo de mensagem não encontrado.");
    if (!isTemplateActive(template)) throw new Error("O modelo selecionado está inativo.");

    const category = getNormalizedCategory(template.type, template.name);
    const audience = getTemplateAudience(template);
    const isSupplierSchedule = data.period.startsWith("supplier:");
    const isBirthdayPeriod =
      data.period === "rel:customer_birthday" || data.period === "rel:company_anniversary";
    const isBirthdayTemplate =
      category === "aniversario_cliente" || category === "aniversario_empresa";
    const isWinbackPeriod = data.period.startsWith("rel:winback");
    const matchesScheduleCategory = isSupplierSchedule
      ? audience === "supplier" && category === "inicial"
      : isBirthdayPeriod
        ? isBirthdayTemplate
        : isWinbackPeriod
          ? category === "reativacao" || category === "pontual"
          : data.period === "rel:one_off"
            ? category === "pontual"
            : audience === "customer" && category === "inicial";

    if (!matchesScheduleCategory) {
      throw new Error("O modelo selecionado não corresponde ao tipo deste agendamento.");
    }
    if (data.period === "rel:one_off") {
      if (!data.previewConfirmed) {
        throw new Error(
          "Execute a prévia de destinatários no SAP e confirme a revisão antes de ativar a campanha pontual.",
        );
      }
    }

    const insertPayload: Record<string, unknown> = {
      name: data.name,
      period: data.period,
      template_id: data.templateId,
      audience_card_codes: data.audienceCardCodes,
      run_time: data.runTime,
      audience_type: isSupplierSchedule ? "supplier" : "customer",
      enabled: true,
    };
    if (data.maxDispatchesPerRun !== undefined) {
      insertPayload.max_dispatches_per_run = data.maxDispatchesPerRun;
    }

    let { data: row, error } = await supabaseAdmin
      .from("schedules")
      .insert(insertPayload as never)
      .select("id")
      .single();

    if (
      error &&
      (error.code === "PGRST204" ||
        error.code === "42703" ||
        error.message?.includes("max_dispatches_per_run") ||
        error.message?.includes("audience_card_codes"))
    ) {
      delete insertPayload.max_dispatches_per_run;
      delete insertPayload.audience_card_codes;
      const retry = await supabaseAdmin
        .from("schedules")
        .insert(insertPayload as never)
        .select("id")
        .single();
      row = retry.data;
      error = retry.error;
    }

    if (error || !row) throw new Error(error?.message || "Falha ao criar agendamento.");
    return { ok: true, id: row.id };
  });

export const toggleSchedule = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((input: unknown) =>
    z
      .object({
        id: pgUuid("ID inválido"),
        enabled: z.boolean(),
        previewConfirmed: z.boolean().optional(),
      })
      .parse(input),
  )
  .handler(async ({ data, context }) => {
    await assertRoles(context, ["admin", "operador"]);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    if (data.enabled) {
      const { data: sch } = await supabaseAdmin
        .from("schedules")
        .select("*")
        .eq("id", data.id)
        .maybeSingle();

      if (sch?.period === "rel:one_off" && !data.previewConfirmed) {
        throw new Error(
          "Execute e confirme a prévia de destinatários no SAP antes de ativar esta campanha pontual.",
        );
      }
    }

    const { error } = await supabaseAdmin
      .from("schedules")
      .update({ enabled: data.enabled })
      .eq("id", data.id);

    if (error) throw new Error(error.message);
    return { ok: true };
  });

export const updateScheduleTime = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((input: unknown) =>
    z
      .object({
        id: pgUuid("ID inválido"),
        runTime: z
          .string()
          .regex(/^\d{2}:\d{2}$/, "Horário inválido")
          .refine((val) => val >= "08:00" && val <= "18:00", {
            message: "O horário deve ser em horário comercial (entre 08:00 e 18:00).",
          }),
        maxDispatchesPerRun: z.number().int().min(1).max(5000).nullable().optional(),
      })
      .parse(input),
  )
  .handler(async ({ data, context }) => {
    await assertRoles(context, ["admin", "operador"]);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    const updatePayload: Record<string, unknown> = { run_time: data.runTime };
    if (data.maxDispatchesPerRun !== undefined) {
      updatePayload.max_dispatches_per_run = data.maxDispatchesPerRun;
    }

    let { error } = await supabaseAdmin
      .from("schedules")
      .update(updatePayload as never)
      .eq("id", data.id);

    if (error && (error.code === "PGRST204" || error.message?.includes("max_dispatches_per_run"))) {
      delete updatePayload.max_dispatches_per_run;
      const retry = await supabaseAdmin
        .from("schedules")
        .update(updatePayload as never)
        .eq("id", data.id);
      error = retry.error;
    }

    if (error) throw new Error(error.message);
    return { ok: true };
  });

export const deleteSchedule = createServerFn({ method: "POST" })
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

    const { error } = await supabaseAdmin.from("schedules").delete().eq("id", data.id);
    if (error) throw new Error(error.message);
    return { ok: true };
  });
