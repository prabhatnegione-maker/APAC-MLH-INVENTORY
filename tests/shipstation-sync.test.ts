// Checks the shipstation-sync edge function's handler with a fake database, ShipStation and OHQ.
// Run: node --test tests/shipstation-sync.test.ts   (or bun test / deno test)
import { test } from "node:test";
import assert from "node:assert/strict";
import { handle } from "../supabase/functions/shipstation-sync/handler.ts";
import { OhqClient, ShipStationClient, type ShipStationOrder } from "../supabase/functions/_shared/shipstation-ohq/index.ts";

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

function ssOrder(id: number, number: string, country: string, note: string | null, items: unknown[], extra: Record<string, unknown> = {}): ShipStationOrder {
  return {
    orderId: id, orderNumber: number, orderKey: "k" + id, orderStatus: "awaiting_shipment", orderDate: "2026-12-12T00:00:00.0000000",
    internalNotes: note, advancedOptions: { storeId: 1 }, items,
    shipTo: { name: "Asha", company: "Hack Pune", street1: "1 Road", street2: null, city: "Pune", state: "MH", postalCode: "411001", country, phone: "+91 1" },
    ...extra,
  };
}

function setup(opts: { perms?: string[]; orders?: ShipStationOrder[]; ohq?: Record<string, string>; ohqStatus?: Record<string, string>; dbOrders?: unknown[]; connected?: boolean; writes?: boolean; onPost?: () => void } = {}) {
  const rpcs: { fn: string; args: any }[] = [];
  const posts: any[] = [];
  const perms = opts.perms ?? ["ship"];
  const caller = {
    rpc: async (fn: string, args: any) => {
      rpcs.push({ fn, args });
      if (fn === "has_perm") return { data: perms.includes(args.p), error: null };
      if (fn === "import_orders") return { data: { added: new Set(args.p_rows.map((r: any) => r.order_number)).size, skipped: 0, lines: args.p_rows.length, addresses: 1 }, error: null };
      if (fn === "set_order_event_dates") return { data: { updated: args.p_rows.length, not_found: 0 }, error: null };
      if (fn === "mark_shipstation_seen") return { data: args.p_order_numbers.length, error: null };
      return { data: null, error: { message: "unexpected " + fn } };
    },
    from: () => {
      const q: any = { select: () => q, eq: () => q, not: () => q, limit: async () => ({ data: opts.dbOrders ?? [], error: null }) };
      return q;
    },
  };
  const orders = opts.orders ?? [];
  const fetch = async (url: string, init: RequestInit = {}) => {
    const u = new URL(url);
    if (u.hostname === "organize.mlh.com") {
      const id = u.pathname.split("/").pop()!;
      const d = opts.ohq?.[id];
      return d ? json(200, { data: { attributes: { name: "E" + id, status: opts.ohqStatus?.[id] ?? "approved", startDate: d } } }) : json(404, {});
    }
    if (u.pathname === "/orders" && (init.method ?? "GET") === "GET") {
      const list = orders.filter((o) => o.orderStatus === u.searchParams.get("orderStatus"));
      return json(200, { orders: list, total: list.length, page: 1, pages: 1 });
    }
    if (u.pathname.startsWith("/orders/") && (init.method ?? "GET") === "GET") return json(200, orders.find((o) => String(o.orderId) === u.pathname.split("/").pop()));
    if (u.pathname === "/orders/createorder") { const b = JSON.parse(String(init.body)); posts.push(b); opts.onPost?.(); return json(200, b); }
    return json(404, {});
  };
  const deps = {
    callerClient: () => caller,
    shipstation: () => (opts.connected === false ? null : new ShipStationClient({ apiKey: "k", apiSecret: "s", fetch, sleep: async () => {} })),
    ohq: () => new OhqClient({ fetch }),
    writesAllowed: opts.writes ?? false,
    today: () => "2026-12-15",
  };
  return { deps, rpcs, posts };
}

const req = (body: unknown, auth = "Bearer t") => new Request("http://x", { method: "POST", headers: { Authorization: auth }, body: JSON.stringify(body) });
const call = async (body: unknown, deps: any, auth?: string) => { const res = await handle(req(body, auth), deps); return { status: res.status, body: await res.json() }; };
const note = (d: string, id: string) => `Original Event Date: ${d} - https://organize.mlh.com/events/${id}-hack [HACK_DAYS_CIO_EMAILS_V1]`;

test("needs a signed-in user with Packing & shipping", async () => {
  assert.equal((await call({ action: "import" }, setup().deps, "")).status, 401);
  assert.equal((await call({ action: "import" }, setup({ perms: [] }).deps)).status, 403);
  assert.equal((await call({ action: "nope" }, setup().deps)).status, 400);
});

test("says clearly when ShipStation isn't connected", async () => {
  const r = await call({ action: "import" }, setup({ connected: false }).deps);
  assert.equal(r.status, 503);
  assert.match(r.body.error, /SHIPSTATION_API_KEY/);
});

test("import pulls India orders, imports them as the caller, and stores OHQ event dates", async () => {
  const s = setup({
    orders: [
      ssOrder(11, "CM-EP-Pune-1", "IN", note("2026-12-16", "16020"), [{ sku: "PR-STK", name: "Sticker", quantity: 50 }, { sku: null, name: "Gift card", quantity: 4 }]),
      ssOrder(12, "SS-900", "IN", null, [{ sku: "PZ-ESP32", name: "ESP32", quantity: 2 }]),
      ssOrder(13, "CM-EP-NYC-1", "US", note("2026-12-20", "16021"), [{ sku: "PR-STK", quantity: 5 }]),
    ],
    ohq: { "16020": "2027-01-09" },
  });
  const r = await call({ action: "import" }, s.deps);
  assert.equal(r.status, 200);
  assert.equal(r.body.orders_in_shipstation, 3);
  assert.equal(r.body.orders_for_countries, 2);
  assert.equal(r.body.added, 2);
  assert.equal(r.body.lines_without_sku, 1);
  assert.deepEqual(r.body.event_dates.changed, [{ order_number: "CM-EP-Pune-1", original_event_date: "2026-12-16", event_date: "2027-01-09" }]);
  const imp = s.rpcs.find((x) => x.fn === "import_orders")!.args.p_rows;
  assert.deepEqual(imp[0], {
    order_number: "CM-EP-Pune-1", order_date: "2026-12-12", event: "Hack Pune", country: "IN", sku: "PR-STK", name: "Sticker", quantity: 50,
    ship_name: "Asha", address1: "1 Road", address2: null, address3: null, city: "Pune", state: "MH", postal_code: "411001", phone: "+91 1",
  });
  assert.equal(imp.length, 2);
  const dates = s.rpcs.find((x) => x.fn === "set_order_event_dates")!.args.p_rows;
  assert.deepEqual(dates, [{ order_number: "CM-EP-Pune-1", shipstation_order_id: 11, ohq_event_id: "16020", original_event_date: "2026-12-16", event_date: "2027-01-09", ohq_event_status: "approved" }]);
  assert.equal(s.posts.length, 0, "import never writes to ShipStation");
  // every order ShipStation still lists (any country) is marked as still waiting there
  assert.deepEqual(s.rpcs.find((x) => x.fn === "mark_shipstation_seen")!.args.p_order_numbers, ["CM-EP-Pune-1", "SS-900", "CM-EP-NYC-1"]);
});

test("a partial pull (since) doesn't mark orders as still waiting in ShipStation", async () => {
  const s = setup({ orders: [ssOrder(12, "SS-900", "IN", null, [{ sku: "A", quantity: 1 }])] });
  const r = await call({ action: "import", since: "2026-12-01T00:00:00Z" }, s.deps);
  assert.equal(r.status, 200);
  assert.equal(s.rpcs.some((x) => x.fn === "mark_shipstation_seen"), false);
});

test("import with countries: [] takes every country", async () => {
  const s = setup({ orders: [ssOrder(13, "SS-1", "US", null, [{ sku: "A", quantity: 1 }])] });
  const r = await call({ action: "import", countries: [] }, s.deps);
  assert.equal(r.body.orders_for_countries, 1);
});

test("check_dates re-checks open orders from the database without ShipStation", async () => {
  const s = setup({ connected: false, ohq: { "1": "2027-01-09", "2": "2026-12-20" }, dbOrders: [
    { order_number: "CM-EP-A", ohq_event_id: "1", original_event_date: "2026-12-16" },
    { order_number: "CM-EP-B", ohq_event_id: "2", original_event_date: "2026-12-20" },
    { order_number: "CM-EP-C", ohq_event_id: "3", original_event_date: "2026-12-21" },
  ] });
  const r = await call({ action: "check_dates" }, s.deps);
  assert.equal(r.status, 200);
  assert.equal(r.body.checked, 3);
  assert.deepEqual(r.body.changed.map((c: any) => c.order_number), ["CM-EP-A"]);
  const rows = s.rpcs.find((x) => x.fn === "set_order_event_dates")!.args.p_rows;
  assert.deepEqual(rows.map((x: any) => [x.order_number, x.event_date]), [["CM-EP-A", "2027-01-09"], ["CM-EP-B", "2026-12-20"], ["CM-EP-C", null]]);
});

test("note_changes is admin-only, dry run by default, and writing needs the switch", async () => {
  const orders = [ssOrder(21, "CM-EP-X", "IN", note("2026-12-16", "7"), [{ sku: "A", quantity: 1 }], { advancedOptions: { customField1: "Fragile" } })];
  assert.equal((await call({ action: "note_changes" }, setup({ orders, ohq: { "7": "2027-01-09" } }).deps)).status, 403);

  const dry = setup({ perms: ["ship", "manage_users"], orders, ohq: { "7": "2027-01-09" } });
  const r = await call({ action: "note_changes" }, dry.deps);
  assert.equal(r.status, 200);
  assert.equal(r.body.apply, false);
  assert.deepEqual(r.body.results[0], { order_number: "CM-EP-X", outcome: "would_write", original_event_date: "2026-12-16", event_date: "2027-01-09", field: "customField2", value: "Event date updated to Sat, Jan 9, 2027 on Dec 15, 2026 by organizer", detail: null });
  assert.equal(dry.posts.length, 0);

  const off = await call({ action: "note_changes", apply: true }, setup({ perms: ["manage_users"], orders, ohq: { "7": "2027-01-09" } }).deps);
  assert.equal(off.status, 403);
  assert.match(off.body.error, /SHIPSTATION_ALLOW_WRITES/);

  const on = setup({ perms: ["manage_users"], orders, ohq: { "7": "2027-01-09" }, writes: true });
  const w = await call({ action: "note_changes", apply: true }, on.deps);
  assert.equal(w.body.results[0].outcome, "written");
  assert.equal(on.posts[0].advancedOptions.customField1, "Fragile");
  assert.equal(on.posts[0].advancedOptions.customField2, "Event date updated to Sat, Jan 9, 2027 on Dec 15, 2026 by organizer");
});

test("cancelled OHQ events are stored and reported", async () => {
  const s = setup({ connected: false, ohq: { "1": "2027-01-09", "2": "2026-12-20" }, ohqStatus: { "1": "cancelled" }, dbOrders: [
    { order_number: "CM-EP-A", ohq_event_id: "1", original_event_date: "2027-01-09" },
    { order_number: "CM-EP-B", ohq_event_id: "2", original_event_date: "2026-12-20" },
    { order_number: "CM-EP-C", ohq_event_id: "3", original_event_date: "2026-12-21" },
  ] });
  const r = await call({ action: "check_dates" }, s.deps);
  assert.deepEqual(r.body.cancelled, [{ order_number: "CM-EP-A", event_date: "2027-01-09" }]);
  assert.deepEqual(r.body.changed, []);
  const rows = s.rpcs.find((x) => x.fn === "set_order_event_dates")!.args.p_rows;
  assert.deepEqual(rows.map((x: any) => [x.order_number, x.ohq_event_status]), [["CM-EP-A", "cancelled"], ["CM-EP-B", "approved"], ["CM-EP-C", null]]);
});

test("note_changes stops starting writes after 90 seconds and still answers", async () => {
  const orders = [1, 2, 3].map((i) => ssOrder(30 + i, "CM-EP-T" + i, "IN", note("2026-12-16", String(i)), [{ sku: "A", quantity: 1 }]));
  let clock = 1_000_000;
  const s = setup({ perms: ["manage_users"], orders, ohq: { "1": "2027-01-09", "2": "2027-01-09", "3": "2027-01-09" }, writes: true,
    onPost: () => { clock += 95_000; } });   // the first write "takes" 95 s (e.g. waiting for ShipStation's rate limit)
  const r = await call({ action: "note_changes", apply: true }, { ...s.deps, now: () => clock });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.results.map((x: any) => x.outcome), ["written", "time_limit", "time_limit"]);
  assert.equal(s.posts.length, 1);
});

test("note_changes writes at most 10 orders per run", async () => {
  const orders = Array.from({ length: 12 }, (_, i) => ssOrder(100 + i, "CM-EP-N" + i, "IN", note("2026-12-16", "9"), [{ sku: "A", quantity: 1 }]));
  const s = setup({ perms: ["manage_users"], orders, ohq: { "9": "2027-01-09" }, writes: true });
  const r = await call({ action: "note_changes", apply: true }, s.deps);
  assert.equal(r.body.results.filter((x: any) => x.outcome === "written").length, 10);
  assert.equal(r.body.results.filter((x: any) => x.outcome === "write_limit").length, 2);
});
