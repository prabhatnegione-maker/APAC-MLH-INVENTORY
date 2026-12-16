// Scheduled ShipStation sync and the daily Slack "orders to ship" message.
// Called by Supabase's scheduler (pg_cron, see supabase/cron.sql), never by people:
//   POST {"alert": false}  every 6 hours: pull ShipStation orders and re-check every OHQ event date.
//   POST {"alert": true}   weekdays 10:00 IST: the same, then post the orders that need shipping to Slack.
// The scheduler sends a secret header that must match the one in Supabase Vault (cron_secret_ok).
// Runs with the service role so it can use the same checked database functions as a person with
// Packing & shipping. Read-only towards ShipStation; Slack gets order numbers, events, dates and counts only.

import { runCheckDates, runImport, NOT_CONNECTED } from "../shipstation-sync/handler.ts";
import { dueOrders, slackMessage, todayIso, type AlertOrder, type OhqClient, type ShipStationClient } from "../_shared/shipstation-ohq/index.ts";

// deno-lint-ignore no-explicit-any
type Client = any;
export interface ScheduledDeps {
  service: () => Client;                                       // service-role client
  shipstation: (deadline?: number) => ShipStationClient | null;
  ohq: () => OhqClient;
  slackWebhook: string;                                        // "" until SLACK_WEBHOOK_URL is set
  appUrl: string;
  postSlack?: (url: string, payload: unknown) => Promise<Response>;
  now?: () => number;
  today?: () => string;
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const SLACK_HOOK = /^https:\/\/hooks\.slack\.com\/services\/[A-Za-z0-9/_-]+$/;
const ALERT_FIELDS = "order_number, event, status, progress, requested, shipped, event_date, original_event_date, event_date_changed, event_cancelled, shipstation_seen_at";

export async function handleScheduled(req: Request, deps: ScheduledDeps): Promise<Response> {
  if (req.method !== "POST") return json({ error: "Use POST." }, 405);
  const db = deps.service();
  const { data: allowed } = await db.rpc("cron_secret_ok", { p_secret: req.headers.get("x-sync-secret") ?? "" });
  if (allowed !== true) return json({ error: "Not allowed." }, 401);

  let body: Record<string, unknown> = {};
  try { body = await req.json(); } catch { /* empty body: sync only */ }
  const alert = body.alert === true;
  const now = deps.now ?? Date.now;
  const started = now();
  const run = await db.from("sync_runs").insert({ summary: { alert } }).select("id").single();
  const runId = run.data?.id ?? null;
  const summary: Record<string, unknown> = { alert };
  const finish = async (ok: boolean, error: string | null) => {
    if (runId !== null) await db.from("sync_runs").update({ finished_at: new Date(now()).toISOString(), ok, summary, error }).eq("id", runId);
  };

  try {
    const ohq = deps.ohq();
    // A few minutes' margin: the database stamps "seen" with its own clock.
    let pulledAt: string | null = new Date(started - 5 * 60_000).toISOString();
    const shipstation = deps.shipstation(started + 120_000);
    if (!shipstation) { summary.import_error = NOT_CONNECTED; pulledAt = null; }
    else {
      try { summary.import = await runImport(db, shipstation, ohq, { countries: ["IN"] }); }
      catch (e) { summary.import_error = (e as Error).message; pulledAt = null; }   // still re-check dates and alert
    }
    summary.check_dates = await runCheckDates(db, ohq);

    if (alert) {
      const { data: setting } = await db.from("app_settings").select("value").eq("key", "ship_lead_days").maybeSingle();
      const leadDays = Number.isInteger(Number(setting?.value)) ? Number(setting.value) : 10;
      const { data: orders, error } = await db.from("order_summary").select(ALERT_FIELDS).eq("status", "open").limit(5000);
      if (error) throw new Error(error.message);
      const report = dueOrders((orders ?? []) as AlertOrder[], { today: deps.today?.() ?? todayIso("Asia/Kolkata"), leadDays, pulledAt });
      const message = slackMessage(report, deps.appUrl);
      let slack = "nothing_to_send";
      if (message) {
        if (!deps.slackWebhook) slack = "not_configured";
        else if (!SLACK_HOOK.test(deps.slackWebhook)) slack = "invalid_webhook";
        else {
          const post = deps.postSlack ?? ((url: string, payload: unknown) => fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) }));
          const res = await post(deps.slackWebhook, message);
          slack = res.ok ? "sent" : `failed_${res.status}`;
        }
      }
      summary.alert_result = { slack, due: report.due.length, cancelled: report.cancelled.length, no_event_date: report.no_event_date, lead_days: leadDays };
    }
    await finish(!summary.import_error, (summary.import_error as string) ?? null);
    return json({ ok: true, ...summary });
  } catch (e) {
    await finish(false, (e as Error).message);
    return json({ ok: false, error: (e as Error).message }, 500);
  }
}
