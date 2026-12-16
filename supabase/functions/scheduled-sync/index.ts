import { createClient } from "jsr:@supabase/supabase-js@2";
import { OhqClient, ShipStationClient } from "../_shared/shipstation-ohq/index.ts";
import { handleScheduled } from "./handler.ts";

const url = Deno.env.get("SUPABASE_URL")!;
const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const apiKey = Deno.env.get("SHIPSTATION_API_KEY") ?? "";
const apiSecret = Deno.env.get("SHIPSTATION_API_SECRET") ?? "";
const noSession = { auth: { persistSession: false, autoRefreshToken: false } };

Deno.serve((req) =>
  handleScheduled(req, {
    service: () => createClient(url, serviceKey, noSession),
    shipstation: (deadline) => (apiKey && apiSecret ? new ShipStationClient({ apiKey, apiSecret, deadline }) : null),
    ohq: () => new OhqClient(),
    slackWebhook: (Deno.env.get("SLACK_WEBHOOK_URL") ?? "").trim(),
    appUrl: Deno.env.get("APP_URL") ?? "https://apacinventory.vercel.app",
  })
);
