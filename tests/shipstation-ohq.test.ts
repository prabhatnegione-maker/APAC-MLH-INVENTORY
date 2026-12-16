// Checks the shared ShipStation / OHQ code in supabase/functions/_shared/shipstation-ohq. Run: node --test tests/shipstation-ohq.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { OhqClient, ShipStationClient, extractOhqEventId, formatDateChangeNote, parseOrderNote, planCustomFieldWrite, syncEventDates, toShipStationDateTime, type ShipStationOrder } from "../supabase/functions/_shared/shipstation-ohq/index.ts";
interface Call { url: string; method: string; body?: unknown; headers: Record<string, string> }

function jsonResponse(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(body === undefined ? "" : JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...headers } });
}

function fakeFetch(handler: (call: Call) => Response | Promise<Response>) {
  const calls: Call[] = [];
  const fetch = async (url: string, init: RequestInit = {}) => {
    const call: Call = {
      url,
      method: init.method ?? "GET",
      body: typeof init.body === "string" ? JSON.parse(init.body) : undefined,
      headers: (init.headers ?? {}) as Record<string, string>
    };
    calls.push(call);
    return handler(call);
  };
  return { fetch, calls };
}

function ohqEvent(id: string, startDate: string, extra: Record<string, unknown> = {}) {
  return { data: { id, type: "events", attributes: { name: "Event " + id, status: "upcoming", startDate, endDate: startDate, startTime: "9:00AM", endTime: "5:00PM", timeZone: "Asia/Kolkata", digital: false, ...extra } } };
}

test("parses the note Zoho writes on Hack Day pack orders", () => {
  const note = "Original Event Date: 2026-12-16 - https://organize.mlh.com/events/16020-codeforge-pune [HACK_DAYS_CIO_EMAILS_V1] [MLH-CM-EP:abc:123]";
  assert.deepEqual(parseOrderNote(note), {
    originalDate: "2026-12-16",
    ohqEventId: "16020",
    ohqUrl: "https://organize.mlh.com/events/16020-codeforge-pune"
  });
});

test("accepts organize.mlh.io and admin links, and links without a slug", () => {
  assert.equal(extractOhqEventId("see https://organize.mlh.io/events/14213-hack-michigan"), "14213");
  assert.equal(extractOhqEventId("https://organize.mlh.com/admin/events/99"), "99");
  assert.equal(parseOrderNote("Original Event Date: 2027-01-02 - https://organize.mlh.com/events/5")?.ohqEventId, "5");
});

test("returns null without an OHQ link and keeps a missing original date as null", () => {
  assert.equal(parseOrderNote("Reason for Shipment: swag"), null);
  assert.equal(parseOrderNote(null), null);
  assert.equal(parseOrderNote("Ship to https://organize.mlh.com/events/7-x")?.originalDate, null);
});

const today = "2026-12-15";
const changed = { changed: true, newDate: "2027-01-09", today };
const note = "Event date updated to Sat, Jan 9, 2027 on Dec 15, 2026 by organizer";

test("formats the note", () => {
  assert.equal(formatDateChangeNote("2027-01-09", today), note);
});

test("unchanged date with no note of ours does nothing", () => {
  assert.deepEqual(planCustomFieldWrite({ customField1: "VIP" }, { changed: false, newDate: "2026-12-16", today }), { action: "none", reason: "unchanged" });
});

test("writes into the first empty field, 1 then 2 then 3", () => {
  assert.deepEqual(planCustomFieldWrite({}, changed), { action: "write", slot: "customField1", value: note, replacesOwnNote: false });
  assert.deepEqual(planCustomFieldWrite({ customField1: "fragile" }, changed), { action: "write", slot: "customField2", value: note, replacesOwnNote: false });
  assert.deepEqual(planCustomFieldWrite({ customField1: "a", customField2: "b", customField3: "  " }, changed), { action: "write", slot: "customField3", value: note, replacesOwnNote: false });
});

test("never overwrites when all three fields hold other text", () => {
  assert.deepEqual(planCustomFieldWrite({ customField1: "a", customField2: "b", customField3: "c" }, changed), { action: "blocked", reason: "all_fields_in_use" });
});

test("does not rewrite a note that already names the new date, even from another day", () => {
  const old = { customField2: "Event date updated to Sat, Jan 9, 2027 on Dec 10, 2026 by organizer", customField1: "x" };
  assert.deepEqual(planCustomFieldWrite(old, changed), { action: "none", reason: "already_noted" });
});

test("updates its own note in place when the date moves again", () => {
  const old = { customField1: "x", customField2: "Event date updated to Tue, Dec 29, 2026 on Dec 10, 2026 by organizer" };
  assert.deepEqual(planCustomFieldWrite(old, changed), { action: "write", slot: "customField2", value: note, replacesOwnNote: true });
});

test("clears only its own note when the date returns to the original", () => {
  const old = { customField1: "keep me", customField3: "Event date updated to Tue, Dec 29, 2026 on Dec 10, 2026 by organizer" };
  assert.deepEqual(planCustomFieldWrite(old, { changed: false, newDate: "2026-12-16", today }), { action: "clear", slot: "customField3" });
});

test("OhqClient reads the public endpoint, caches, and returns null on 404", async () => {
  const { fetch, calls } = fakeFetch((c) => c.url.endsWith("/404") ? jsonResponse(404, { status: 404 }) : jsonResponse(200, ohqEvent("16020", "2027-01-09")));
  const ohq = new OhqClient({ fetch });
  const event = await ohq.getEvent("16020");
  assert.equal(event?.startDate, "2027-01-09");
  assert.equal(event?.url, "https://organize.mlh.com/events/16020");
  await ohq.getEvent(16020);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://organize.mlh.com/api/v2/events/16020");
  assert.equal(await ohq.getEvent("404"), null);
});

test("OhqClient throws on server errors and does not cache them", async () => {
  let fail = true;
  const { fetch } = fakeFetch(() => fail ? jsonResponse(500, {}) : jsonResponse(200, ohqEvent("1", "2027-01-01")));
  const ohq = new OhqClient({ fetch });
  await assert.rejects(ohq.getEvent("1"), /failed with 500/);
  fail = false;
  assert.equal((await ohq.getEvent("1"))?.startDate, "2027-01-01");
});

test("ShipStationClient pages through orders with basic auth", async () => {
  const { fetch, calls } = fakeFetch((c) => {
    const page = Number(new URL(c.url).searchParams.get("page"));
    return jsonResponse(200, { orders: [{ orderId: page, orderNumber: "CM-EP-" + page }], total: 2, page, pages: 2 });
  });
  const ss = new ShipStationClient({ apiKey: "k", apiSecret: "s", fetch });
  const ids = [];
  for await (const o of ss.listOrders({ orderStatus: "awaiting_shipment" })) ids.push(o.orderId);
  assert.deepEqual(ids, [1, 2]);
  assert.equal(calls[0].headers.Authorization, "Basic " + Buffer.from("k:s").toString("base64"));
  assert.match(calls[0].url, /orderStatus=awaiting_shipment/);
  assert.match(calls[0].url, /pageSize=500/);
});

test("ShipStationClient waits and retries on 429", async () => {
  let first = true;
  const waits: number[] = [];
  const { fetch, calls } = fakeFetch(() => {
    if (first) { first = false; return jsonResponse(429, { message: "Too many" }, { "X-Rate-Limit-Reset": "7" }); }
    return jsonResponse(200, { orderId: 5, orderNumber: "x" });
  });
  const ss = new ShipStationClient({ apiKey: "k", apiSecret: "s", fetch, sleep: async (ms) => { waits.push(ms); } });
  assert.equal((await ss.getOrder(5)).orderId, 5);
  assert.deepEqual(waits, [8000]);
  assert.equal(calls.length, 2);
});

test("upsertOrder refuses orders without an orderKey", async () => {
  const ss = new ShipStationClient({ apiKey: "k", apiSecret: "s", fetch: async () => jsonResponse(200, {}) });
  await assert.rejects(ss.upsertOrder({ orderId: 1, orderNumber: "x", orderKey: "", orderStatus: "awaiting_shipment" }), /orderKey/);
});

test("Date values are sent in ShipStation's Pacific time format", () => {
  assert.equal(toShipStationDateTime(new Date("2026-12-15T20:30:00Z")), "2026-12-15 12:30:00");
  assert.equal(toShipStationDateTime("2026-12-01 00:00:00"), "2026-12-01 00:00:00");
});

function order(id: number, note: string, fields: Record<string, string> = {}, status = "awaiting_shipment"): ShipStationOrder {
  return { orderId: id, orderNumber: "CM-EP-Order-" + id, orderKey: "key" + id, orderStatus: status, internalNotes: note, advancedOptions: { storeId: 1, ...fields }, items: [{ sku: "PACK" }] };
}

function world(orders: ShipStationOrder[], ohqDates: Record<string, string>) {
  const store = new Map(orders.map((o) => [o.orderId, structuredClone(o)]));
  const { fetch, calls } = fakeFetch((c) => {
    const url = new URL(c.url);
    if (url.hostname === "organize.mlh.com") {
      const id = url.pathname.split("/").pop()!;
      return ohqDates[id] ? jsonResponse(200, ohqEvent(id, ohqDates[id])) : jsonResponse(404, {});
    }
    if (c.method === "GET" && url.pathname === "/orders") {
      const status = url.searchParams.get("orderStatus");
      const list = [...store.values()].filter((o) => o.orderStatus === status);
      return jsonResponse(200, { orders: list, total: list.length, page: 1, pages: 1 });
    }
    if (c.method === "GET" && url.pathname.startsWith("/orders/")) return jsonResponse(200, store.get(Number(url.pathname.split("/").pop())));
    if (c.method === "POST" && url.pathname === "/orders/createorder") {
      const body = c.body as ShipStationOrder;
      store.set(body.orderId, body);
      return jsonResponse(200, body);
    }
    return jsonResponse(404, {});
  });
  return {
    store, calls,
    shipstation: new ShipStationClient({ apiKey: "k", apiSecret: "s", fetch, sleep: async () => {} }),
    ohq: new OhqClient({ fetch })
  };
}

const orderNote = (date: string, id: string) => `Original Event Date: ${date} - https://organize.mlh.com/events/${id}-event [HACK_DAYS_CIO_EMAILS_V1]`;

test("dry run reports what would change and writes nothing", async () => {
  const w = world([
    order(1, orderNote("2026-12-16", "101")),
    order(2, orderNote("2026-12-20", "102")),
    order(3, "Reason for Shipment: stickers"),
    order(4, orderNote("2026-12-15", "104"), { customField1: "a", customField2: "b", customField3: "c" })
  ], { "101": "2027-01-09", "102": "2026-12-20", "104": "2026-12-29" });
  const results = await syncEventDates(w.shipstation, w.ohq, { today: "2026-12-15" });
  const byId = Object.fromEntries(results.map((r) => [r.orderId, r]));
  assert.equal(byId[1].outcome, "would_write");
  assert.equal(byId[2].outcome, "skipped");
  assert.equal(byId[3].detail, "no_ohq_link");
  assert.equal(byId[4].outcome, "blocked");
  assert.equal(w.calls.filter((c) => c.method === "POST").length, 0);
});

test("apply writes into the first free field and keeps everything else on the order", async () => {
  const w = world([order(1, orderNote("2026-12-16", "101"), { customField1: "Fragile" })], { "101": "2027-01-09" });
  const [result] = await syncEventDates(w.shipstation, w.ohq, { apply: true, today: "2026-12-15" });
  assert.equal(result.outcome, "written");
  const saved = w.store.get(1)!;
  assert.equal(saved.advancedOptions?.customField1, "Fragile");
  assert.equal(saved.advancedOptions?.customField2, "Event date updated to Sat, Jan 9, 2027 on Dec 15, 2026 by organizer");
  assert.equal(saved.advancedOptions?.storeId, 1);
  assert.deepEqual(saved.items, [{ sku: "PACK" }]);
  assert.equal(saved.orderKey, "key1");

  const again = await syncEventDates(w.shipstation, w.ohq, { apply: true, today: "2026-12-16" });
  assert.equal(again[0].outcome, "skipped");
  assert.equal(again[0].detail, "already_noted");
});

test("apply re-reads the live order and respects fields filled since the list was pulled", async () => {
  const w = world([order(1, orderNote("2026-12-16", "101"))], { "101": "2027-01-09" });
  const original = w.shipstation.getOrder.bind(w.shipstation);
  w.shipstation.getOrder = async (id) => {
    const live = await original(id);
    return { ...live, advancedOptions: { ...live.advancedOptions, customField1: "a", customField2: "b", customField3: "c" } };
  };
  const [result] = await syncEventDates(w.shipstation, w.ohq, { apply: true, today: "2026-12-15" });
  assert.equal(result.outcome, "blocked");
  assert.equal(w.calls.filter((c) => c.method === "POST").length, 0);
});

test("apply skips orders that shipped in the meantime and honours the write cap", async () => {
  const w = world([order(1, orderNote("2026-12-16", "101")), order(2, orderNote("2026-12-16", "102")), order(3, orderNote("2026-12-16", "103"))], { "101": "2027-01-09", "102": "2027-01-10", "103": "2027-01-11" });
  const original = w.shipstation.getOrder.bind(w.shipstation);
  w.shipstation.getOrder = async (id) => {
    const live = await original(id);
    return Number(id) === 1 ? { ...live, orderStatus: "shipped" } : live;
  };
  const results = await syncEventDates(w.shipstation, w.ohq, { apply: true, maxWrites: 1, today: "2026-12-15" });
  assert.deepEqual(results.map((r) => r.outcome), ["not_editable", "written", "write_limit"]);
});

test("clears its own note when OHQ returns to the original date", async () => {
  const w = world([order(1, orderNote("2026-12-16", "101"), { customField1: "Event date updated to Sat, Jan 9, 2027 on Dec 10, 2026 by organizer", customField2: "keep" })], { "101": "2026-12-16" });
  const [result] = await syncEventDates(w.shipstation, w.ohq, { apply: true, today: "2026-12-15" });
  assert.equal(result.outcome, "cleared");
  assert.equal(w.store.get(1)!.advancedOptions?.customField1, "");
  assert.equal(w.store.get(1)!.advancedOptions?.customField2, "keep");
});

test("the client never waits for the rate limit past its deadline", async () => {
  let t = 0;
  const slept: number[] = [];
  const sleep = async (ms: number) => { slept.push(ms); t += ms; };
  // 429 asking to wait 60 s, with only 30 s left: fail fast instead of waiting
  const busy = fakeFetch(() => jsonResponse(429, {}, { "X-Rate-Limit-Reset": "59" }));
  const late = new ShipStationClient({ apiKey: "k", apiSecret: "s", fetch: busy.fetch, sleep, now: () => t, deadline: 30_000 });
  await assert.rejects(late.getOrder(1), /rate limit/);
  assert.deepEqual(slept, []);
  assert.equal(busy.calls.length, 1);
  // last call before the limit runs out: no slow-down wait when it would pass the deadline
  const low = fakeFetch(() => jsonResponse(200, { orderId: 1 }, { "X-Rate-Limit-Remaining": "1", "X-Rate-Limit-Reset": "40" }));
  const c = new ShipStationClient({ apiKey: "k", apiSecret: "s", fetch: low.fetch, sleep, now: () => t, deadline: 30_000 });
  assert.equal((await c.getOrder(1)).orderId, 1);
  assert.deepEqual(slept, []);
  // with time to spare it still waits as before
  const roomy = new ShipStationClient({ apiKey: "k", apiSecret: "s", fetch: low.fetch, sleep, now: () => t, deadline: 120_000 });
  await roomy.getOrder(1);
  assert.deepEqual(slept, [41_000]);
});
