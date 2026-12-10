import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth, assertAdmin } from "@/integrations/supabase/auth-middleware";
import { testSapConnection, listSapSubgroups } from "@/integrations/sap/sap-client.server";
import { testZenviaConnection } from "@/integrations/zenvia/zenvia.server";
import { testSmtpConnection } from "@/integrations/email/email.server";
import type { AppSettingsData, SystemLogEntry } from "./types";

export const getAppSettings = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }): Promise<AppSettingsData> => {
    await assertAdmin(context);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    const { data, error } = await supabaseAdmin
      .from("app_settings")
      .select("*")
      .eq("id", 1)
      .maybeSingle();

    if (error) throw new Error(error.message);

    const rawRow = (data ?? {}) as Record<string, unknown>;
    const rawCustom = Array.isArray(rawRow.custom_subgroups)
      ? (rawRow.custom_subgroups as Array<Record<string, unknown>>)
      : [];
    const metaEntry = rawCustom.find((item) => item?.__meta === "winback_config");
    const cleanSubgroups = rawCustom.filter(
      (item) => !item?.__meta,
    ) as AppSettingsData["custom_subgroups"];

    return {
      thank_you_promoter: data?.thank_you_promoter ?? null,
      thank_you_detractor: data?.thank_you_detractor ?? null,
      retry_interval_hours: data?.retry_interval_hours ?? 24,
      max_retry_attempts: data?.max_retry_attempts ?? 3,
      blocked_subgroups: data?.blocked_subgroups ?? [],
      custom_subgroups: cleanSubgroups ?? [],
      email_template_subject: data?.email_template_subject ?? "Pesquisa de Satisfação Petruz",
      email_template_body: data?.email_template_body ?? "",
      current_environment: (data?.current_environment as "test" | "production") || "test",
      winback_enabled:
        typeof rawRow.winback_enabled === "boolean"
          ? rawRow.winback_enabled
          : typeof metaEntry?.winback_enabled === "boolean"
            ? metaEntry.winback_enabled
            : true,
      inactivity_days_threshold:
        typeof rawRow.inactivity_days_threshold === "number"
          ? rawRow.inactivity_days_threshold
          : typeof metaEntry?.inactivity_days_threshold === "number"
            ? metaEntry.inactivity_days_threshold
            : 120,
      winback_cooldown_days:
        typeof rawRow.winback_cooldown_days === "number"
          ? rawRow.winback_cooldown_days
          : typeof metaEntry?.winback_cooldown_days === "number"
            ? metaEntry.winback_cooldown_days
            : 30,
      winback_min_historical_orders:
        typeof rawRow.winback_min_historical_orders === "number"
          ? rawRow.winback_min_historical_orders
          : typeof metaEntry?.winback_min_historical_orders === "number"
            ? metaEntry.winback_min_historical_orders
            : 1,
      company_anniversary_field:
        typeof rawRow.company_anniversary_field === "string"
          ? rawRow.company_anniversary_field
          : "",
      auto_dispatch_paused:
        typeof rawRow.auto_dispatch_paused === "boolean"
          ? rawRow.auto_dispatch_paused
          : typeof metaEntry?.auto_dispatch_paused === "boolean"
            ? metaEntry.auto_dispatch_paused
            : false,
      max_dispatches_per_run:
        typeof rawRow.max_dispatches_per_run === "number"
          ? rawRow.max_dispatches_per_run
          : typeof metaEntry?.max_dispatches_per_run === "number"
            ? metaEntry.max_dispatches_per_run
            : 100,
      retry_window_birthday_same_day:
        typeof rawRow.retry_window_birthday_same_day === "boolean"
          ? rawRow.retry_window_birthday_same_day
          : typeof metaEntry?.retry_window_birthday_same_day === "boolean"
            ? metaEntry.retry_window_birthday_same_day
            : true,
      retry_window_winback_hours:
        typeof rawRow.retry_window_winback_hours === "number"
          ? rawRow.retry_window_winback_hours
          : typeof metaEntry?.retry_window_winback_hours === "number"
            ? metaEntry.retry_window_winback_hours
            : 48,
      retry_window_campaigns_hours:
        typeof rawRow.retry_window_campaigns_hours === "number"
          ? rawRow.retry_window_campaigns_hours
          : typeof metaEntry?.retry_window_campaigns_hours === "number"
            ? metaEntry.retry_window_campaigns_hours
            : 48,
      pending_stale_minutes:
        typeof rawRow.pending_stale_minutes === "number"
          ? rawRow.pending_stale_minutes
          : typeof metaEntry?.pending_stale_minutes === "number"
            ? metaEntry.pending_stale_minutes
            : 30,
    };
  });

const AppSettingsSchema = z.object({
  thank_you_promoter: z.string().nullable().optional(),
  thank_you_detractor: z.string().nullable().optional(),
  retry_interval_hours: z.number().int().min(1).max(168).default(24),
  max_retry_attempts: z.number().int().min(1).max(10).default(3),
  blocked_subgroups: z.array(z.string()).default([]),
  custom_subgroups: z.array(z.record(z.string(), z.unknown())).optional().default([]),
  email_template_subject: z.string().min(1).default("Pesquisa de Satisfação Petruz"),
  email_template_body: z.string().default(""),
  current_environment: z.enum(["test", "production"]).default("test"),
  winback_enabled: z.boolean().default(true),
  inactivity_days_threshold: z.number().int().min(15).max(730).default(120),
  winback_cooldown_days: z.number().int().min(1).max(365).default(30),
  winback_min_historical_orders: z.number().int().min(1).max(100).default(1),
  company_anniversary_field: z
    .string()
    .trim()
    .max(80)
    .regex(/^$|^U_[A-Za-z0-9_]+$/, "Informe o campo SAP no formato U_SeuCampo")
    .default(""),
  auto_dispatch_paused: z.boolean().default(false),
  max_dispatches_per_run: z.number().int().min(1).max(5000).default(100),
  retry_window_birthday_same_day: z.boolean().default(true),
  retry_window_winback_hours: z.number().int().min(1).max(336).default(48),
  retry_window_campaigns_hours: z.number().int().min(1).max(336).default(48),
  pending_stale_minutes: z.number().int().min(5).max(1440).default(30),
});

export const saveAppSettings = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((input: unknown) => AppSettingsSchema.parse(input))
  .handler(async ({ data, context }) => {
    await assertAdmin(context);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    const { data: existingSettings } = await supabaseAdmin
      .from("app_settings")
      .select("custom_subgroups")
      .eq("id", 1)
      .maybeSingle();
    const existingRawCustom = Array.isArray(existingSettings?.custom_subgroups)
      ? (existingSettings.custom_subgroups as Array<Record<string, unknown>>)
      : [];
    const preservedMetaEntries = existingRawCustom.filter(
      (item) => item?.__meta && item.__meta !== "winback_config",
    );

    const cleanCustomSubgroups = (data.custom_subgroups || []).filter((item) => !item?.__meta);
    const customSubgroupsWithMeta = [
      ...cleanCustomSubgroups,
      ...preservedMetaEntries,
      {
        __meta: "winback_config",
        winback_enabled: data.winback_enabled,
        inactivity_days_threshold: data.inactivity_days_threshold,
        winback_cooldown_days: data.winback_cooldown_days,
        winback_min_historical_orders: data.winback_min_historical_orders,
        auto_dispatch_paused: data.auto_dispatch_paused,
        max_dispatches_per_run: data.max_dispatches_per_run,
        retry_window_birthday_same_day: data.retry_window_birthday_same_day,
        retry_window_winback_hours: data.retry_window_winback_hours,
        retry_window_campaigns_hours: data.retry_window_campaigns_hours,
        pending_stale_minutes: data.pending_stale_minutes,
      },
    ];

    const fullPayload: Record<string, unknown> = {
      thank_you_promoter: data.thank_you_promoter || null,
      thank_you_detractor: data.thank_you_detractor || null,
      retry_interval_hours: data.retry_interval_hours,
      max_retry_attempts: data.max_retry_attempts,
      blocked_subgroups: data.blocked_subgroups,
      custom_subgroups: customSubgroupsWithMeta,
      email_template_subject: data.email_template_subject,
      email_template_body: data.email_template_body,
      current_environment: data.current_environment,
      winback_enabled: data.winback_enabled,
      inactivity_days_threshold: data.inactivity_days_threshold,
      winback_cooldown_days: data.winback_cooldown_days,
      winback_min_historical_orders: data.winback_min_historical_orders,
      company_anniversary_field: data.company_anniversary_field,
      auto_dispatch_paused: data.auto_dispatch_paused,
      max_dispatches_per_run: data.max_dispatches_per_run,
      retry_window_birthday_same_day: data.retry_window_birthday_same_day,
      retry_window_winback_hours: data.retry_window_winback_hours,
      retry_window_campaigns_hours: data.retry_window_campaigns_hours,
      pending_stale_minutes: data.pending_stale_minutes,
      updated_at: new Date().toISOString(),
    };

    let { error } = await supabaseAdmin
      .from("app_settings")
      .update(fullPayload as never)
      .eq("id", 1);

    // Fallback if the database migration adding native columns has not been run yet
    if (error && (error.code === "PGRST204" || error.code === "42703")) {
      delete fullPayload.winback_enabled;
      delete fullPayload.inactivity_days_threshold;
      delete fullPayload.winback_cooldown_days;
      delete fullPayload.winback_min_historical_orders;
      delete fullPayload.company_anniversary_field;
      delete fullPayload.auto_dispatch_paused;
      delete fullPayload.max_dispatches_per_run;
      delete fullPayload.retry_window_birthday_same_day;
      delete fullPayload.retry_window_winback_hours;
      delete fullPayload.retry_window_campaigns_hours;
      delete fullPayload.pending_stale_minutes;
      const retry = await supabaseAdmin
        .from("app_settings")
        .update(fullPayload as never)
        .eq("id", 1);
      error = retry.error;
    }

    if (error) throw new Error(error.message);
    return { ok: true };
  });

export const listSystemLogs = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((input: unknown) =>
    z
      .object({
        startDate: z.string().optional(),
        endDate: z.string().optional(),
        level: z.string().optional(),
      })
      .parse(input),
  )
  .handler(async ({ data, context }) => {
    await assertAdmin(context);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    let query = supabaseAdmin
      .from("system_logs")
      .select("*")
      .order("created_at", { ascending: false })
      .limit(500);

    if (data.level && data.level !== "all") {
      query = query.eq("level", data.level);
    }
    if (data.startDate) {
      query = query.gte("created_at", `${data.startDate}T00:00:00`);
    }
    if (data.endDate) {
      query = query.lte("created_at", `${data.endDate}T23:59:59`);
    }

    const { data: logs, error } = await query;
    if (error) throw new Error(error.message);
    return (logs ?? []) as unknown as SystemLogEntry[];
  });

export const logLogsExport = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((input: unknown) =>
    z
      .object({
        count: z.number(),
        startDate: z.string().optional(),
        endDate: z.string().optional(),
        level: z.string().optional(),
      })
      .parse(input),
  )
  .handler(async ({ data, context }) => {
    await assertAdmin(context);
    const { userId } = context;
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    await supabaseAdmin.from("system_logs").insert({
      level: "info",
      category: "logs_export",
      message: `Exported ${data.count} log records`,
      user_id: userId,
      details: JSON.stringify({
        recordsExported: data.count,
        filters: {
          startDate: data.startDate,
          endDate: data.endDate,
          level: data.level,
        },
      }),
    });

    return { ok: true };
  });

export const testInfrastructureConnections = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    await assertAdmin(context);
    const [sap, zenvia, smtp] = await Promise.all([
      testSapConnection(),
      testZenviaConnection(),
      testSmtpConnection(),
    ]);
    return { sap, zenvia, smtp };
  });

export const getSapSubgroupsList = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    await assertAdmin(context);
    return await listSapSubgroups();
  });
