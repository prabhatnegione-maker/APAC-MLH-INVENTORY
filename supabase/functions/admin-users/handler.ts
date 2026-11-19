// Admin-only user management. Runs on Supabase's servers so the secret service-role
// key never reaches the browser. All permission rules (who may manage users, the
// "always one admin" rule, valid roles) are checked in the database functions,
// called here with the *caller's* identity.

export const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

// deno-lint-ignore no-explicit-any
type Client = any;
export interface Deps {
  callerClient: (authHeader: string) => Client; // acts as the signed-in user
  adminClient: () => Client;                    // service role (server only)
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

const BAN_FOREVER = "876000h"; // ~100 years

export async function handle(req: Request, deps: Deps): Promise<Response> {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "Use POST." }, 405);
  try {
    const authHeader = req.headers.get("Authorization") || "";
    if (!authHeader.startsWith("Bearer ")) return json({ error: "You must be signed in." }, 401);
    const caller = deps.callerClient(authHeader);

    const { data: allowed, error: permErr } = await caller.rpc("has_perm", { p: "manage_users" });
    if (permErr || allowed !== true) return json({ error: "Only an admin can manage users." }, 403);

    const admin = deps.adminClient();
    let body: Record<string, unknown>;
    try { body = await req.json(); } catch { return json({ error: "Invalid request." }, 400); }
    const action = String(body.action || "");

    if (action === "create") {
      const email = String(body.email || "").trim().toLowerCase();
      const password = String(body.password || "");
      const fullName = String(body.full_name || "").trim();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return json({ error: "Enter a valid email address." }, 400);
      if (password.length < 8) return json({ error: "The temporary password must be at least 8 characters." }, 400);
      if (!["admin", "manager", "staff", "viewer"].includes(String(body.role))) return json({ error: "Please choose a role." }, 400);

      const { data, error } = await admin.auth.admin.createUser({
        email, password, email_confirm: true, user_metadata: { full_name: fullName },
      });
      if (error) {
        const msg = /already|registered|exists/i.test(error.message) ? "A user with this email already exists." : error.message;
        return json({ error: msg }, 400);
      }
      const userId = data.user.id;
      const { error: accessErr } = await caller.rpc("set_user_access", {
        p_user_id: userId, p_full_name: fullName || null, p_role: body.role,
        p_perms: Array.isArray(body.perms) ? body.perms : null, p_active: true,
      });
      if (accessErr) {
        await admin.auth.admin.deleteUser(userId); // undo: no half-created users
        return json({ error: accessErr.message }, 400);
      }
      return json({ ok: true, user_id: userId });
    }

    if (action === "set_active") {
      const userId = String(body.user_id || "");
      const active = body.active === true;
      const { error } = await caller.rpc("set_user_active", { p_user_id: userId, p_active: active });
      if (error) return json({ error: error.message }, 400);
      const { error: banErr } = await admin.auth.admin.updateUserById(userId, { ban_duration: active ? "none" : BAN_FOREVER });
      if (banErr) return json({ error: banErr.message }, 400);
      return json({ ok: true });
    }

    if (action === "reset_password") {
      const userId = String(body.user_id || "");
      const password = String(body.password || "");
      if (password.length < 8) return json({ error: "The temporary password must be at least 8 characters." }, 400);
      const { data: rows, error: findErr } = await caller.from("user_access").select("user_id").eq("user_id", userId);
      if (findErr) return json({ error: findErr.message }, 400);
      if (!rows || !rows.length) return json({ error: "User not found." }, 404);
      const { error } = await admin.auth.admin.updateUserById(userId, { password });
      if (error) return json({ error: error.message }, 400);
      return json({ ok: true });
    }

    return json({ error: "Unknown action." }, 400);
  } catch (e) {
    return json({ error: (e as Error)?.message || String(e) }, 500);
  }
}
