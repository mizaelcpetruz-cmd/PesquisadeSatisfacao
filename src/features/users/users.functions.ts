import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth, assertAdmin } from "@/integrations/supabase/auth-middleware";
import type { UserItem } from "./types";

export const listUsers = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }): Promise<UserItem[]> => {
    await assertAdmin(context);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    const [profilesRes, rolesRes] = await Promise.all([
      supabaseAdmin
        .from("profiles")
        .select("id, email, full_name, status, created_at")
        .order("created_at", { ascending: false }),
      supabaseAdmin.from("user_roles").select("user_id, role"),
    ]);

    if (profilesRes.error) throw new Error(profilesRes.error.message);
    if (rolesRes.error) throw new Error(rolesRes.error.message);

    const profiles = profilesRes.data ?? [];
    const roles = rolesRes.data ?? [];
    const roleByUser = new Map<string, string[]>();
    for (const r of roles) {
      const arr = roleByUser.get(r.user_id as string) ?? [];
      arr.push(r.role as string);
      roleByUser.set(r.user_id as string, arr);
    }

    return (profiles ?? []).map((p) => {
      const rs = roleByUser.get(p.id as string) ?? [];
      return {
        id: p.id as string,
        email: p.email as string | null,
        fullName: p.full_name as string | null,
        status: (p.status as "approved" | "pending" | "disabled") || "pending",
        createdAt: p.created_at as string,
        role: rs.includes("admin") ? ("supervisor" as const) : ("operador" as const),
      };
    });
  });

export const createUser = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((input: unknown) =>
    z
      .object({
        email: z.string().trim().email("E-mail inválido"),
        fullName: z.string().trim().min(2, "Nome deve ter no mínimo 2 caracteres"),
        role: z.enum(["supervisor", "operador"]),
        password: z
          .string()
          .min(8, "Senha deve ter no mínimo 8 caracteres")
          .regex(/[A-Za-z]/, "A senha deve conter letras")
          .regex(/[0-9]/, "A senha deve conter números"),
      })
      .parse(input),
  )
  .handler(async ({ data, context }) => {
    await assertAdmin(context);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    const { data: newUser, error } = await supabaseAdmin.auth.admin.createUser({
      email: data.email,
      password: data.password,
      email_confirm: true,
      user_metadata: {
        full_name: data.fullName,
      },
    });

    if (error || !newUser.user) {
      throw new Error(error?.message ?? "Falha ao criar usuário na base de autenticação.");
    }

    const userId = newUser.user.id;

    // Items 10 & 16: Ensure transactional consistency and approval of administratively created users
    try {
      const { error: profileErr } = await supabaseAdmin
        .from("profiles")
        .update({ status: "approved" })
        .eq("id", userId);

      if (profileErr) {
        throw new Error(`Falha ao definir status aprovado para novo usuário: ${profileErr.message}`);
      }

      const dbRole = data.role === "supervisor" ? "admin" : "operador";
      const { error: delErr } = await supabaseAdmin
        .from("user_roles")
        .delete()
        .eq("user_id", userId);

      if (delErr) {
        throw new Error(`Falha ao inicializar papéis do usuário: ${delErr.message}`);
      }

      const { error: insErr } = await supabaseAdmin
        .from("user_roles")
        .insert({ user_id: userId, role: dbRole });

      if (insErr) {
        throw new Error(`Falha ao atribuir papel do usuário: ${insErr.message}`);
      }

      return { ok: true, userId };
    } catch (compoundErr) {
      // Rollback auth user creation if profile or roles assignment failed
      console.error("[createUser] Erro na configuração do perfil. Realizando rollback:", compoundErr);
      await supabaseAdmin.auth.admin.deleteUser(userId);
      throw compoundErr;
    }
  });

export const updateUserRole = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((input: unknown) =>
    z
      .object({
        userId: z.string().uuid("ID de usuário inválido"),
        role: z.enum(["supervisor", "operador"]),
      })
      .parse(input),
  )
  .handler(async ({ data, context }) => {
    await assertAdmin(context);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    // Item 16: Check target existence and verify all database operations
    const { data: targetProfile, error: pErr } = await supabaseAdmin
      .from("profiles")
      .select("id")
      .eq("id", data.userId)
      .maybeSingle();

    if (pErr || !targetProfile) {
      throw new Error("Usuário alvo não localizado no sistema.");
    }

    const dbRole = data.role === "supervisor" ? "admin" : "operador";

    // 1. Try atomic database transaction via RPC (defined in security hardening migration)
    const { error: rpcErr } = await (supabaseAdmin.rpc as any)("set_user_role", {
      _user_id: data.userId,
      _new_role: dbRole,
    });

    if (!rpcErr) {
      return { ok: true };
    }

    // 2. Fallback with non-destructive upsert-first + explicit rollback if RPC not yet applied
    const { data: previousRoles, error: fetchRolesErr } = await supabaseAdmin
      .from("user_roles")
      .select("role")
      .eq("user_id", data.userId);

    if (fetchRolesErr) {
      throw new Error(`Falha ao consultar papéis atuais: ${fetchRolesErr.message}`);
    }

    const hadTargetRole = (previousRoles ?? []).some((r) => r.role === dbRole);

    // Upsert the new role FIRST so the user never has zero roles
    const { error: upsertErr } = await supabaseAdmin
      .from("user_roles")
      .upsert({ user_id: data.userId, role: dbRole }, { onConflict: "user_id,role" });

    if (upsertErr) {
      throw new Error(`Falha ao atribuir novo papel: ${upsertErr.message}`);
    }

    // Remove any other roles different from the target role
    const { error: delErr } = await supabaseAdmin
      .from("user_roles")
      .delete()
      .eq("user_id", data.userId)
      .neq("role", dbRole);

    if (delErr) {
      // Rollback: if the target role wasn't present before, remove it and restore previous state
      if (!hadTargetRole) {
        await supabaseAdmin
          .from("user_roles")
          .delete()
          .eq("user_id", data.userId)
          .eq("role", dbRole);
      }
      throw new Error(`Falha ao remover papel anterior (rollback executado): ${delErr.message}`);
    }

    return { ok: true };
  });

export const updateUserStatus = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((input: unknown) =>
    z
      .object({
        userId: z.string().uuid("ID de usuário inválido"),
        status: z.enum(["approved", "pending", "disabled"]),
      })
      .parse(input),
  )
  .handler(async ({ data, context }) => {
    await assertAdmin(context);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    // Item 10 & 15: Administrative approval / status workflow with error verification
    const { error } = await supabaseAdmin
      .from("profiles")
      .update({ status: data.status, updated_at: new Date().toISOString() })
      .eq("id", data.userId);

    if (error) {
      throw new Error(`Falha ao atualizar status do usuário: ${error.message}`);
    }

    // Complement profile status with Auth ban/unban to revoke active sessions when disabled
    const { error: banErr } = await supabaseAdmin.auth.admin.updateUserById(data.userId, {
      ban_duration: data.status === "disabled" ? "876000h" : "none",
    });

    if (banErr) {
      console.warn(
        `[updateUserStatus] Status atualizado no perfil, mas falha ao sincronizar bloqueio Auth (${data.userId}):`,
        banErr.message,
      );
    }

    return { ok: true };
  });

export const resetUserPassword = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((input: unknown) =>
    z
      .object({
        userId: z.string().uuid("ID de usuário inválido"),
        newPassword: z
          .string()
          .min(8, "Senha deve ter no mínimo 8 caracteres")
          .regex(/[A-Za-z]/, "A senha deve conter letras")
          .regex(/[0-9]/, "A senha deve conter números"),
      })
      .parse(input),
  )
  .handler(async ({ data, context }) => {
    await assertAdmin(context);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    const { error: authErr } = await supabaseAdmin.auth.admin.updateUserById(data.userId, {
      password: data.newPassword,
    });
    if (authErr) throw new Error(authErr.message);

    const { error: profileErr } = await supabaseAdmin
      .from("profiles")
      .update({ require_password_change: true, updated_at: new Date().toISOString() })
      .eq("id", data.userId);

    if (profileErr) {
      throw new Error(`Falha ao registrar exigência de troca de senha: ${profileErr.message}`);
    }

    return { ok: true };
  });
