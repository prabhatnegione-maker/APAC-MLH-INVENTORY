import { createClient } from "jsr:@supabase/supabase-js@2";
import { handleAction } from "./handler.ts";

const url = Deno.env.get("SUPABASE_URL")!;
const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const noSession = { auth: { persistSession: false, autoRefreshToken: false } };

Deno.serve((req) =>
  handleAction(req, {
    service: () => createClient(url, serviceKey, noSession),
    signingSecret: (Deno.env.get("SLACK_SIGNING_SECRET") ?? "").trim(),
  })
);
