import { createMiddleware } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "./types";

async function authenticateRequest() {
  const SUPABASE_URL = process.env.SUPABASE_URL;
  const SUPABASE_PUBLISHABLE_KEY = process.env.SUPABASE_PUBLISHABLE_KEY;

  if (!SUPABASE_URL || !SUPABASE_PUBLISHABLE_KEY) {
    const missing = [
      ...(!SUPABASE_URL ? ["SUPABASE_URL"] : []),
      ...(!SUPABASE_PUBLISHABLE_KEY ? ["SUPABASE_PUBLISHABLE_KEY"] : []),
    ];
    const message = `Missing Supabase environment variable(s): ${missing.join(", ")}. Connect Supabase in Lovable Cloud.`;
    console.error(`[Supabase] ${message}`);
    throw new Error(message);
  }

  const request = getRequest();

  if (!request?.headers) {
    throw new Error("Unauthorized: No request headers available");
  }

  const authHeader = request.headers.get("authorization");

  if (!authHeader) {
    throw new Error("Unauthorized: No authorization header provided");
  }

  if (!authHeader.startsWith("Bearer ")) {
    throw new Error("Unauthorized: Only Bearer tokens are supported");
  }

  const token = authHeader.replace("Bearer ", "");
  if (!token) {
    throw new Error("Unauthorized: No token provided");
  }

  const supabase = createClient<Database>(SUPABASE_URL!, SUPABASE_PUBLISHABLE_KEY!, {
    global: {
      headers: {
        Authorization: `Bearer ${token}`,
      },
    },
    auth: {
      storage: undefined,
      persistSession: false,
      autoRefreshToken: false,
    },
  });

  const { data, error } = await supabase.auth.getClaims(token);
  if (error || !data?.claims) {
    throw new Error("Unauthorized: Invalid token");
  }

  if (!data.claims.sub) {
    throw new Error("Unauthorized: No user ID found in token");
  }

  return {
    supabase,
    userId: data.claims.sub,
    claims: data.claims,
  };
}

/**
 * Validates JWT session only (used strictly by `getMyAccess` to allow the UI to display
 * the "Pending Approval" or "Disabled" state screen).
 */
export const requireSupabaseSession = createMiddleware({ type: "function" }).server(
  async ({ next }) => {
    const authCtx = await authenticateRequest();
    return next({ context: authCtx });
  },
);

/**
 * Central authentication & approval middleware used by all protected server functions.
 * Enforces both a valid JWT session AND `profiles.status === "approved"`.
 */
export const requireSupabaseAuth = createMiddleware({ type: "function" }).server(
  async ({ next }) => {
    const authCtx = await authenticateRequest();

    const { data: profile } = await authCtx.supabase
      .from("profiles")
      .select("status")
      .eq("id", authCtx.userId)
      .maybeSingle();

    if (!profile || profile.status !== "approved") {
      throw new Error(
        "Acesso bloqueado: Sua conta ainda não foi aprovada pelo supervisor ou está inativa.",
      );
    }

    return next({
      context: authCtx,
    });
  },
);

export async function assertAdmin(ctx: {
  supabase: SupabaseClient<Database>;
  userId: string;
}): Promise<void> {
  const { data: profile } = await ctx.supabase
    .from("profiles")
    .select("status")
    .eq("id", ctx.userId)
    .maybeSingle();

  if (!profile || profile.status !== "approved") {
    throw new Error("Acesso bloqueado: Sua conta ainda não foi aprovada pelo supervisor ou está inativa.");
  }

  const { data, error } = await ctx.supabase.rpc("has_role", {
    _user_id: ctx.userId,
    _role: "admin",
  });
  if (error) throw new Error(error.message);
  if (!data) throw new Error("Acesso restrito ao supervisor.");
}

export async function assertRoles(
  ctx: { supabase: SupabaseClient<Database>; userId: string },
  allowedRoles: Array<"admin" | "operador">,
): Promise<void> {
  const { data: profile } = await ctx.supabase
    .from("profiles")
    .select("status")
    .eq("id", ctx.userId)
    .maybeSingle();

  if (!profile || profile.status !== "approved") {
    throw new Error("Acesso bloqueado: Sua conta ainda não foi aprovada pelo supervisor ou está inativa.");
  }

  const checks = await Promise.all(
    allowedRoles.map(async (role) => {
      const { data, error } = await ctx.supabase.rpc("has_role", {
        _user_id: ctx.userId,
        _role: role,
      });
      return !error && data === true;
    }),
  );

  if (!checks.some(Boolean)) {
    throw new Error("Acesso não autorizado para o seu perfil.");
  }
}
