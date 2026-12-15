import { createClient } from "jsr:@supabase/supabase-js@2";
import { OhqClient, ShipStationClient } from "../_shared/shipstation-ohq/index.ts";
import { handle } from "./handler.ts";

const url = Deno.env.get("SUPABASE_URL")!;
const anonKey = Deno.env.get("SUPABASE_ANON_KEY")!;
const apiKey = Deno.env.get("SHIPSTATION_API_KEY") ?? "";
const apiSecret = Deno.env.get("SHIPSTATION_API_SECRET") ?? "";
const noSession = { auth: { persistSession: false, autoRefreshToken: false } };

Deno.serve((req) =>
  handle(req, {
    callerClient: (authHeader) => createClient(url, anonKey, { ...noSession, global: { headers: { Authorization: authHeader } } }),
    shipstation: (deadline) => (apiKey && apiSecret ? new ShipStationClient({ apiKey, apiSecret, deadline }) : null),
    ohq: () => new OhqClient(),
    writesAllowed: Deno.env.get("SHIPSTATION_ALLOW_WRITES") === "true",
  })
);
