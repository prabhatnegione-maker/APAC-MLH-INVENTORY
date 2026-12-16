// Scheduled ShipStation sync and the daily Slack "orders to ship" message.
// Called by Supabase's scheduler (pg_cron, see supabase/cron.sql), never by people:
//   POST {"alert": false}  every 6 hours: pull ShipStation orders and re-check every OHQ event date.
//   POST {"alert": true}   weekdays 10:00 IST: the same, then post the orders that need shipping to Slack.
//   POST {"low_stock": true}  Mondays 10:05 IST: post the items that are low or out of stock and not on order,
//                          each with a "Mark as ordered" button (handled by the slack-actions function).
// The scheduler sends a secret header that must match the one in Supabase Vault (cron_secret_ok).
// Runs with the service role so it can use the same checked database functions as a person with
// Packing & shipping. Read-only towards ShipStation; Slack gets order numbers, events, dates and counts only.

import { runCheckDates, runImport, NOT_CONNECTED } from "../shipstation-sync/handler.ts";
import {
  dueOrders, itemsToOrder, lowStockMessage, slackMessage, todayIso,
  type AlertOrder, type OhqClient, type OnOrderRow, type ShipStationClient, type StockRow,
} from "../_shared/shipstation-ohq/index.ts";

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
  if (body.low_stock === true) return lowStock(db, deps, now);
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
      const slack = message ? await postSlack(deps, message) : "nothing_to_send";
      summary.alert_result = { slack, due: report.due.length, cancelled: report.cancelled.length, no_event_date: report.no_event_date, lead_days: leadDays };
    }
    await finish(!summary.import_error, (summary.import_error as string) ?? null);
    return json({ ok: true, ...summary });
  } catch (e) {
    await finish(false, (e as Error).message);
    return json({ ok: false, error: (e as Error).message }, 500);
  }
}

async function postSlack(deps: ScheduledDeps, message: unknown) {
  if (!deps.slackWebhook) return "not_configured";
  if (!SLACK_HOOK.test(deps.slackWebhook)) return "invalid_webhook";
  const post = deps.postSlack ?? ((url: string, payload: unknown) => fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) }));
  const res = await post(deps.slackWebhook, message);
  return res.ok ? "sent" : `failed_${res.status}`;
}

// The weekly low-stock message. Recorded in sync_runs with summary.kind = "low_stock".
async function lowStock(db: Client, deps: ScheduledDeps, now: () => number): Promise<Response> {
  const run = await db.from("sync_runs").insert({ summary: { kind: "low_stock" } }).select("id").single();
  const runId = run.data?.id ?? null;
  const summary: Record<string, unknown> = { kind: "low_stock" };
  try {
    const [stock, onOrder] = await Promise.all([
      db.from("stock_levels").select("id, sku, name, unit, category, on_hand, reorder_level, status, is_active").eq("is_active", true).limit(5000),
      db.from("items_on_order").select("item_id, ordered_at, ordered_by, overdue").limit(5000),
    ]);
    if (stock.error) throw new Error(stock.error.message);
    if (onOrder.error) throw new Error(onOrder.error.message);
    const items = itemsToOrder((stock.data ?? []) as StockRow[], (onOrder.data ?? []) as OnOrderRow[]);
    const message = lowStockMessage(items, { appUrl: deps.appUrl, nowIso: new Date(now()).toISOString() });
    summary.items = items.length;
    summary.on_order = (onOrder.data ?? []).length;
    summary.slack = message ? await postSlack(deps, message) : "nothing_to_send";
    if (runId !== null) await db.from("sync_runs").update({ finished_at: new Date(now()).toISOString(), ok: true, summary }).eq("id", runId);
    return json({ ok: true, ...summary });
  } catch (e) {
    if (runId !== null) await db.from("sync_runs").update({ finished_at: new Date(now()).toISOString(), ok: false, summary, error: (e as Error).message }).eq("id", runId);
    return json({ ok: false, error: (e as Error).message }, 500);
  }
}
