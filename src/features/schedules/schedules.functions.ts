import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth, assertRoles } from "@/integrations/supabase/auth-middleware";
import { getNormalizedCategory, isTemplateActive } from "@/features/templates/types";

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
        /^rel:winback:(?:[3-9]\d|[1-6]\d\d|7[0-2]\d|730)$/.test(value) ||
        ["rel:customer_birthday", "rel:company_anniversary", "rel:one_off"].includes(value),
      "Tipo ou período de agendamento inválido.",
    ),
  templateId: z.string().uuid("Selecione um modelo válido"),
  audienceCardCodes: z
    .array(z.string().trim().regex(/^[A-Za-z0-9._-]{1,50}$/))
    .max(200)
    .optional()
    .default([]),
  runTime: z
    .string()
    .regex(/^\d{2}:\d{2}$/, "Horário inválido (formato HH:MM)")
    .refine((val) => val >= "08:00" && val <= "18:00", {
      message: "O horário deve ser estritamente em horário comercial (entre 08:00 e 18:00).",
    }),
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
    const scheduleCategory = data.period.startsWith("rel:winback")
      ? "reativacao"
      : data.period === "rel:customer_birthday"
        ? "aniversario_cliente"
        : data.period === "rel:company_anniversary"
          ? "aniversario_empresa"
          : data.period === "rel:one_off"
            ? "pontual"
            : "inicial";
    if (category !== scheduleCategory) {
      throw new Error("O modelo selecionado não corresponde ao tipo deste agendamento.");
    }
    if (data.period === "rel:one_off" && data.audienceCardCodes.length === 0) {
      throw new Error("Campanhas pontuais precisam informar os CardCodes de destinatários.");
    }

    let { data: row, error } = await supabaseAdmin
      .from("schedules")
      .insert({
        name: data.name,
        period: data.period,
        template_id: data.templateId,
        audience_card_codes: data.audienceCardCodes,
        run_time: data.runTime,
        enabled: true,
      })
      .select("id")
      .single();

    if (error || !row) throw new Error(error?.message || "Falha ao criar agendamento.");
    return { ok: true, id: row.id };
  });

export const toggleSchedule = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((input: unknown) =>
    z
      .object({
        id: z.string().uuid("ID inválido"),
        enabled: z.boolean(),
      })
      .parse(input),
  )
  .handler(async ({ data, context }) => {
    await assertRoles(context, ["admin", "operador"]);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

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
        id: z.string().uuid("ID inválido"),
        runTime: z
          .string()
          .regex(/^\d{2}:\d{2}$/, "Horário inválido")
          .refine((val) => val >= "08:00" && val <= "18:00", {
            message: "O horário deve ser em horário comercial (entre 08:00 e 18:00).",
          }),
      })
      .parse(input),
  )
  .handler(async ({ data, context }) => {
    await assertRoles(context, ["admin", "operador"]);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    const { error } = await supabaseAdmin
      .from("schedules")
      .update({ run_time: data.runTime })
      .eq("id", data.id);

    if (error) throw new Error(error.message);
    return { ok: true };
  });

export const deleteSchedule = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((input: unknown) =>
    z
      .object({
        id: z.string().uuid("ID inválido"),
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
