import { createClient } from "jsr:@supabase/supabase-js@2";
import { handle } from "./handler.ts";

const url = Deno.env.get("SUPABASE_URL")!;
const anonKey = Deno.env.get("SUPABASE_ANON_KEY")!;
const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const noSession = { auth: { persistSession: false, autoRefreshToken: false } };

Deno.serve((req) =>
  handle(req, {
    callerClient: (authHeader) => createClient(url, anonKey, { ...noSession, global: { headers: { Authorization: authHeader } } }),
    adminClient: () => createClient(url, serviceKey, noSession),
  })
);
