import { handle } from "../supabase/functions/admin-users/handler.ts";
let log: string[] = [];
function fakes(opts: { isAdmin?: boolean; accessErr?: string; createErr?: string; activeErr?: string; found?: boolean } = {}) {
  log = [];
  const caller = {
    rpc: async (fn: string, args: any) => {
      log.push(`rpc ${fn} ${JSON.stringify(args)}`);
      if (fn === "has_perm") return { data: opts.isAdmin !== false, error: null };
      if (fn === "set_user_access") return { data: null, error: opts.accessErr ? { message: opts.accessErr } : null };
      if (fn === "set_user_active") return { data: null, error: opts.activeErr ? { message: opts.activeErr } : null };
      return { data: null, error: { message: "unexpected" } };
    },
    from: () => ({ select: () => ({ eq: async () => ({ data: opts.found === false ? [] : [{ user_id: "u1" }], error: null }) }) }),
  };
  const admin = { auth: { admin: {
    createUser: async (a: any) => { log.push(`createUser ${a.email} confirm=${a.email_confirm}`); return opts.createErr ? { data: null, error: { message: opts.createErr } } : { data: { user: { id: "new-id" } }, error: null }; },
    deleteUser: async (id: string) => { log.push(`deleteUser ${id}`); return { error: null }; },
    updateUserById: async (id: string, a: any) => { log.push(`update ${id} ${JSON.stringify(a)}`); return { error: null }; },
  } } };
  return { callerClient: () => caller, adminClient: () => admin };
}
const req = (body: any, auth = "Bearer t") => new Request("http://x", { method: "POST", headers: { Authorization: auth }, body: JSON.stringify(body) });
const run = async (name: string, r: Request, d: any, expectStatus: number) => {
  const res = await handle(r, d); const b = await res.json().catch(() => ({}));
  const ok = res.status === expectStatus;
  console.log(`${ok ? "PASS" : "FAIL"} ${name}: ${res.status} ${JSON.stringify(b)} | ${log.join(" ; ")}`);
  if (!ok) process.exitCode = 1;
};
const create = { action: "create", email: " New@Mlh.io ", password: "temp-pass-1", full_name: "New", role: "staff", perms: ["ship"] };
await run("no token", req(create, ""), fakes(), 401);
await run("not admin", req(create), fakes({ isAdmin: false }), 403);
await run("create ok", req(create), fakes(), 200);
await run("bad email", req({ ...create, email: "nope" }), fakes(), 400);
await run("short password", req({ ...create, password: "short" }), fakes(), 400);
await run("bad role", req({ ...create, role: "boss" }), fakes(), 400);
await run("duplicate email", req(create), fakes({ createErr: "A user with this email address has already been registered" }), 400);
await run("db rejects -> auth user rolled back", req(create), fakes({ accessErr: "Unknown permission." }), 400);
await run("deactivate", req({ action: "set_active", user_id: "u1", active: false }), fakes(), 200);
await run("reactivate", req({ action: "set_active", user_id: "u1", active: true }), fakes(), 200);
await run("deactivate self blocked by db (no ban)", req({ action: "set_active", user_id: "me", active: false }), fakes({ activeErr: "You can't deactivate your own account." }), 400);
await run("reset password", req({ action: "reset_password", user_id: "u1", password: "another-1" }), fakes(), 200);
await run("reset unknown user", req({ action: "reset_password", user_id: "zz", password: "another-1" }), fakes({ found: false }), 404);
await run("unknown action", req({ action: "x" }), fakes(), 400);
const pre = await handle(new Request("http://x", { method: "OPTIONS" }), fakes()); console.log("OPTIONS", pre.status, pre.headers.get("Access-Control-Allow-Origin"));
