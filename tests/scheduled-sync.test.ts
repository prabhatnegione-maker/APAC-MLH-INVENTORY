// Checks the due-order rules, the Slack message and the scheduled-sync server function with fakes.
// Run: node --test tests/scheduled-sync.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { dueOrders, slackMessage, addDays, type AlertOrder } from "../supabase/functions/_shared/shipstation-ohq/index.ts";
import { handleScheduled } from "../supabase/functions/scheduled-sync/handler.ts";
import { OhqClient, ShipStationClient } from "../supabase/functions/_shared/shipstation-ohq/index.ts";

const o = (n: string, extra: Partial<AlertOrder> = {}): AlertOrder => ({ order_number: n, status: "open", progress: "open", requested: 100, shipped: 0, ...extra });
const TODAY = "2026-12-16";
const SEEN = "2026-12-16T04:31:00Z", PULLED = "2026-12-16T04:25:00Z", OLD = "2026-12-15T22:00:00Z";

test("an order is due once its event is 10 days or less away (or past) and it isn't fully packed", () => {
  const r = dueOrders([
    o("A-26", { event_date: "2026-12-26", shipstation_seen_at: SEEN }),                     // exactly 10 days: due (ship by today)
    o("B-27", { event_date: "2026-12-27", shipstation_seen_at: SEEN }),                     // 11 days: not yet
    o("C-20", { event_date: "2026-12-20", progress: "partly_packed", shipped: 40 }),        // 4 days, partly packed: due
    o("D-10", { event_date: "2026-12-10" }),                                                 // event passed, still open: due
    o("E-packed", { event_date: "2026-12-18", progress: "packed", shipped: 100 }),           // packed: not due
    o("F-cancelled-order", { event_date: "2026-12-18", status: "cancelled", progress: "cancelled" }),
    o("G-none"),                                                                             // no event date
    o("H-off", { event_date: "2026-12-19", event_cancelled: true }),                         // event cancelled
  ], { today: TODAY, leadDays: 10, pulledAt: PULLED });
  assert.deepEqual(r.due.map((d) => [d.order_number, d.ship_by, d.days_to_event]), [["D-10", "2026-11-30", -6], ["C-20", "2026-12-10", 4], ["A-26", "2026-12-16", 10]]);
  assert.deepEqual(r.cancelled.map((c) => c.order_number), ["H-off"]);
  assert.equal(r.no_event_date, 1);
  // ShipStation listed A this run; C and D were not listed (shipped or cancelled there?)
  assert.deepEqual(r.due.map((d) => d.awaiting_in_shipstation), [false, false, true]);
});

test("the lead time comes from the setting, and an old 'seen' time means not awaiting any more", () => {
  const r = dueOrders([o("X", { event_date: "2026-12-30", shipstation_seen_at: OLD })], { today: TODAY, leadDays: 14, pulledAt: PULLED });
  assert.equal(r.due[0].ship_by, "2026-12-16");
  assert.equal(r.due[0].awaiting_in_shipstation, false);
  // without a fresh pull (ShipStation unreachable) nobody is flagged as gone
  assert.equal(dueOrders([o("X", { event_date: "2026-12-30" })], { today: TODAY, leadDays: 14, pulledAt: null }).due[0].awaiting_in_shipstation, true);
  assert.equal(addDays("2026-03-01", -1), "2026-02-28");
});

test("the Slack message lists due and cancelled orders, escapes text, and is skipped when there's nothing", () => {
  const r = dueOrders([
    o("CM-EP-CoreHack-89386", { event: "Core<Hack> & Co", event_date: "2026-12-20", requested: 900, shipstation_seen_at: SEEN }),
    o("CM-EP-Pune-1", { event_date: "2026-12-24", original_event_date: "2026-12-16", event_date_changed: true, requested: 2004, shipped: 4, shipstation_seen_at: OLD }),
    o("CM-EP-Off-1", { event_date: "2026-12-19", event_cancelled: true }),
    o("Dailey Context"),
  ], { today: TODAY, leadDays: 10, pulledAt: PULLED });
  const m = slackMessage(r, "https://apacinventory.vercel.app/")!.text;
  assert.match(m, /\*2 orders within 10 days of the event and not fully packed:\*/);
  assert.match(m, /`CM-EP-CoreHack-89386` Core&lt;Hack&gt; &amp; Co · event Sun 20 Dec \(in 4 days\) · ship by 10 Dec · 0\/900 packed/);
  assert.match(m, /`CM-EP-Pune-1` · event Thu 24 Dec \(in 8 days\) · ship by 14 Dec · 4\/2,004 packed · date moved from 16 Dec\n {4}:warning: No longer awaiting in ShipStation/);
  assert.match(m, /Event cancelled in OHQ: check before shipping:\*\n• `CM-EP-Off-1` · was 19 Dec/);
  assert.match(m, /_1 other open order has no event date, so it isn't checked._/);
  assert.match(m, /<https:\/\/apacinventory\.vercel\.app\/#\/orders\|Open Orders in APAC Inventory>$/);
  assert.equal(slackMessage(dueOrders([o("Later", { event_date: "2027-02-01" }), o("No date")], { today: TODAY, leadDays: 10 }), "x"), null);
});

// ---------- the scheduled-sync function ----------
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

function fakeDb(opts: { secretOk?: boolean; orders?: AlertOrder[]; lead?: number } = {}) {
  const rpcs: { fn: string; args: any }[] = [];
  const runs: any[] = [];
  const db = {
    rpc: async (fn: string, args: any) => {
      rpcs.push({ fn, args });
      if (fn === "cron_secret_ok") return { data: opts.secretOk !== false && args.p_secret === "s3cret", error: null };
      if (fn === "import_orders") return { data: { added: 1, skipped: 0, lines: 1, addresses: 1 }, error: null };
      if (fn === "set_order_event_dates") return { data: { updated: args.p_rows.length, not_found: 0 }, error: null };
      if (fn === "mark_shipstation_seen") return { data: args.p_order_numbers.length, error: null };
      return { data: null, error: { message: "unexpected " + fn } };
    },
    from: (table: string) => {
      const q: any = {
        _t: table, select: () => q, eq: () => q, not: () => q, maybeSingle: async () => ({ data: table === "app_settings" ? { value: opts.lead ?? 10 } : null, error: null }),
        limit: async () => ({ data: table === "order_summary" ? (opts.orders ?? []) : [], error: null }),
        insert: (row: any) => { runs.push({ ...row }); return { select: () => ({ single: async () => ({ data: { id: runs.length }, error: null }) }) }; },
        update: (row: any) => ({ eq: async () => { Object.assign(runs[runs.length - 1], row); return { error: null }; } }),
      };
      return q;
    },
  };
  return { db, rpcs, runs };
}
const ssFetch = async (url: string) => {
  const u = new URL(url);
  if (u.pathname === "/orders") return json(200, { orders: u.searchParams.get("orderStatus") === "awaiting_shipment" ? [{
    orderId: 1, orderNumber: "CM-EP-A", orderKey: "k", orderStatus: "awaiting_shipment", items: [{ sku: "X", quantity: 1 }], shipTo: { country: "IN" } }] : [], pages: 1 });
  return json(404, {});
};
const deps = (f: ReturnType<typeof fakeDb>, extra: Record<string, unknown> = {}) => ({
  service: () => f.db,
  shipstation: () => new ShipStationClient({ apiKey: "k", apiSecret: "s", fetch: ssFetch, sleep: async () => {} }),
  ohq: () => new OhqClient({ fetch: async () => json(404, {}) }),
  slackWebhook: "https://hooks.slack.com/services/T0/B0/xyz",
  appUrl: "https://apacinventory.vercel.app",
  today: () => TODAY,
  ...extra,
});
const req = (body: unknown, secret = "s3cret") => new Request("http://x", { method: "POST", headers: { "x-sync-secret": secret }, body: JSON.stringify(body) });

test("refuses calls without the scheduler's secret", async () => {
  const f = fakeDb();
  const res = await handleScheduled(req({ alert: true }, "guess"), deps(f) as any);
  assert.equal(res.status, 401);
  assert.equal(f.rpcs.length, 1);   // only the secret check ran
  assert.equal(f.runs.length, 0);
});

test("the 6-hourly run syncs and re-checks dates but never posts to Slack", async () => {
  const f = fakeDb({ orders: [o("CM-EP-A", { event_date: "2026-12-18" })] });
  const posts: unknown[] = [];
  const res = await handleScheduled(req({}), deps(f, { postSlack: async (_u: string, p: unknown) => { posts.push(p); return json(200, {}); } }) as any);
  const body = await res.json();
  assert.equal(res.status, 200);
  assert.deepEqual(f.rpcs.map((r) => r.fn), ["cron_secret_ok", "import_orders", "mark_shipstation_seen"]);
  assert.equal(posts.length, 0);
  assert.equal(body.import.orders_in_shipstation, 1);
  assert.equal(f.runs[0].ok, true);
});

test("the daily run posts due orders to Slack and records the result", async () => {
  const f = fakeDb({ orders: [o("CM-EP-A", { event_date: "2026-12-18", shipstation_seen_at: new Date().toISOString() }), o("Later", { event_date: "2027-03-01" })] });
  const posts: { url: string; p: any }[] = [];
  const res = await handleScheduled(req({ alert: true }), deps(f, { postSlack: async (url: string, p: unknown) => { posts.push({ url, p }); return json(200, {}); } }) as any);
  const body = await res.json();
  assert.equal(posts.length, 1);
  assert.equal(posts[0].url, "https://hooks.slack.com/services/T0/B0/xyz");
  assert.match(posts[0].p.text, /`CM-EP-A` · event Fri 18 Dec \(in 2 days\)/);
  assert.doesNotMatch(posts[0].p.text, /No longer awaiting/);
  assert.deepEqual(body.alert_result, { slack: "sent", due: 1, cancelled: 0, no_event_date: 0, lead_days: 10 });
  assert.deepEqual(f.runs[0].summary.alert_result, body.alert_result);
});

test("without a webhook, or with one that isn't Slack's, nothing is posted and the run says why", async () => {
  for (const [hook, why] of [["", "not_configured"], ["https://evil.example/hook", "invalid_webhook"]]) {
    const f = fakeDb({ orders: [o("CM-EP-A", { event_date: "2026-12-18" })] });
    let posted = false;
    const res = await handleScheduled(req({ alert: true }), deps(f, { slackWebhook: hook, postSlack: async () => { posted = true; return json(200, {}); } }) as any);
    assert.equal((await res.json()).alert_result.slack, why);
    assert.equal(posted, false);
  }
});

test("if ShipStation isn't connected it still re-checks dates and alerts, and the run is marked not ok", async () => {
  const f = fakeDb({ orders: [o("CM-EP-A", { event_date: "2026-12-18" })] });
  const res = await handleScheduled(req({ alert: true }), deps(f, { shipstation: () => null, postSlack: async () => json(200, {}) }) as any);
  const body = await res.json();
  assert.match(body.import_error, /isn't connected/);
  assert.equal(body.alert_result.slack, "sent");
  assert.equal(f.runs[0].ok, false);
});
