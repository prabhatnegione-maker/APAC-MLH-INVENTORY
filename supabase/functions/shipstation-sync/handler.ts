// ShipStation orders and OHQ event dates. Runs on Supabase's servers so the ShipStation API key
// (a Supabase secret) never reaches the browser. Database writes go through import_orders and
// set_order_event_dates with the *caller's* identity, so the usual permission checks apply.
//
// Actions (POST JSON):
//   {"action":"import", "countries"?: ["IN"], "since"?: ISO date-time}
//       Pull open ShipStation orders (awaiting shipment / on hold) into the app, then check the
//       event date of every Hack Day pack order against OHQ. Packing & shipping.
//   {"action":"check_dates"}
//       Re-check the OHQ event date of every open order that has an OHQ event. Packing & shipping.
//   {"action":"note_changes", "apply"?: boolean}
//       Note moved event dates in ShipStation's Custom Field 1, 2 or 3 (never overwriting other
//       text). Dry run unless apply is true; writing also needs SHIPSTATION_ALLOW_WRITES=true. Admins.
//       At most 10 orders per run, and no new write after 90 seconds, so the function always answers
//       before Supabase's 150-second request limit; the rest show as "next run".

import {
  checkEventDates, pullOrders, syncEventDates, EDITABLE_STATUSES,
  type DateCheckResult, type OhqClient, type ShipStationClient, type ShipStationOrder,
} from "../_shared/shipstation-ohq/index.ts";

export const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

// deno-lint-ignore no-explicit-any
type Client = any;
export interface Deps {
  callerClient: (authHeader: string) => Client;   // acts as the signed-in user
  shipstation: (deadline?: number) => ShipStationClient | null;  // null when the API key isn't set
  ohq: () => OhqClient;
  writesAllowed: boolean;
  today?: () => string;
  now?: () => number;
}

// Supabase cuts a request off after 150 seconds without a response. ShipStation may ask us to wait up
// to a minute when the shared 40-calls-a-minute limit runs out, so we stop starting writes at 90 s and
// never wait for ShipStation past 120 s: the function always gets to report what it did.
export const STOP_WRITING_AFTER_MS = 90_000;
export const SHIPSTATION_DEADLINE_MS = 120_000;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

export const NOT_CONNECTED = "ShipStation isn't connected yet. An admin needs to add SHIPSTATION_API_KEY and SHIPSTATION_API_SECRET as Supabase secrets.";

type Str = string | null | undefined;
interface ShipTo { name?: Str; company?: Str; street1?: Str; street2?: Str; street3?: Str; city?: Str; state?: Str; postalCode?: Str; country?: Str; phone?: Str }
interface Item { sku?: Str; name?: Str; quantity?: number | null }

export function orderRows(order: ShipStationOrder): { rows: Record<string, unknown>[]; withoutSku: number } {
  const to = (order.shipTo ?? {}) as ShipTo;
  const items = (Array.isArray(order.items) ? order.items : []) as Item[];
  const rows: Record<string, unknown>[] = [];
  let withoutSku = 0;
  for (const item of items) {
    const sku = (item.sku ?? "").trim();
    const quantity = Number(item.quantity);
    if (!sku || !Number.isInteger(quantity) || quantity <= 0) { withoutSku += 1; continue; }
    rows.push({
      order_number: order.orderNumber,
      order_date: (order.orderDate ?? "").slice(0, 10) || null,
      event: to.company || null,
      country: to.country || null,
      sku, name: item.name || null, quantity,
      ship_name: to.name || null, address1: to.street1 || null, address2: to.street2 || null, address3: to.street3 || null,
      city: to.city || null, state: to.state || null, postal_code: to.postalCode || null, phone: to.phone || null,
    });
  }
  return { rows, withoutSku };
}

function dateRows(checks: DateCheckResult[], shipstationIds = new Map<string, number>()) {
  return checks
    .filter((c) => c.ohqEventId && ["changed", "unchanged", "no_original_date", "ohq_no_date", "ohq_not_found"].includes(c.status))
    .map((c) => ({
      order_number: c.orderNumber,
      shipstation_order_id: shipstationIds.get(c.orderNumber) ?? null,
      ohq_event_id: c.ohqEventId,
      original_event_date: c.originalDate,
      event_date: c.ohqStartDate,
      ohq_event_status: c.ohqEvent?.status || null,
    }));
}

const CANCELLED = new Set(["cancelled", "canceled"]);
const isCancelled = (c: DateCheckResult) => CANCELLED.has(String(c.ohqEvent?.status ?? "").trim().toLowerCase());

const summarize = (checks: DateCheckResult[]) => ({
  checked: checks.filter((c) => c.ohqEventId).length,
  changed: checks.filter((c) => c.changed).map((c) => ({ order_number: c.orderNumber, original_event_date: c.originalDate, event_date: c.ohqStartDate })),
  cancelled: checks.filter(isCancelled).map((c) => ({ order_number: c.orderNumber, event_date: c.ohqStartDate })),
  failed: checks.filter((c) => c.status === "ohq_error").length,
});

// Re-check the OHQ event date of every open order that has an OHQ event, and save what OHQ says.
// `caller` is the signed-in person's client, or the service-role client for the scheduled sync.
export async function runCheckDates(caller: Client, ohq: OhqClient) {
  const { data, error } = await caller.from("orders")
    .select("order_number, ohq_event_id, original_event_date").eq("status", "open").not("ohq_event_id", "is", null).limit(5000);
  if (error) throw new UserError(error.message);
  const checks: DateCheckResult[] = [];
  for (const row of data as { order_number: string; ohq_event_id: string; original_event_date: string | null }[]) {
    try {
      const event = await ohq.getEvent(row.ohq_event_id);
      const start = event?.startDate ?? null;
      checks.push({
        orderId: 0, orderNumber: row.order_number, orderStatus: "open", ohqEventId: row.ohq_event_id, ohqEvent: event,
        originalDate: row.original_event_date, ohqStartDate: start,
        status: !event ? "ohq_not_found" : !start ? "ohq_no_date" : !row.original_event_date ? "no_original_date" : start !== row.original_event_date ? "changed" : "unchanged",
        changed: !!(start && row.original_event_date && start !== row.original_event_date),
      });
    } catch (e) {
      checks.push({ orderId: 0, orderNumber: row.order_number, orderStatus: "open", ohqEventId: row.ohq_event_id, ohqEvent: null, originalDate: row.original_event_date, ohqStartDate: null, status: "ohq_error", changed: false, error: (e as Error).message });
    }
  }
  const rows = dateRows(checks);
  if (rows.length) {
    const { error: saveErr } = await caller.rpc("set_order_event_dates", { p_rows: rows });
    if (saveErr) throw new UserError(saveErr.message);
  }
  return { ok: true, ...summarize(checks) };
}

// Pull open ShipStation orders (awaiting shipment / on hold), import new ones for the chosen countries,
// mark every pulled order as still waiting in ShipStation, and check Hack Day event dates in OHQ.
export async function runImport(caller: Client, shipstation: ShipStationClient, ohq: OhqClient, opts: { countries?: unknown; since?: unknown } = {}) {
  const countries = Array.isArray(opts.countries) ? opts.countries.map((c) => String(c).trim().toUpperCase()).filter(Boolean) : ["IN"];
  const since = typeof opts.since === "string" && opts.since ? new Date(opts.since) : undefined;
  if (since && Number.isNaN(since.getTime())) throw new UserError("since must be a date and time.");
  const pulled = await pullOrders(shipstation, { statuses: EDITABLE_STATUSES, orderNumberPrefix: null, modifyDateStart: since });
  const orders = pulled.filter((o) => !countries.length || countries.includes(String((o.shipTo as ShipTo | undefined)?.country ?? "").toUpperCase()));
  const rows: Record<string, unknown>[] = [];
  let withoutSku = 0;
  const kept: ShipStationOrder[] = [];
  for (const order of orders) {
    const r = orderRows(order);
    withoutSku += r.withoutSku;
    if (r.rows.length) { rows.push(...r.rows); kept.push(order); }
  }
  let imported = { added: 0, skipped: 0, lines: 0, addresses: 0 };
  if (rows.length) {
    const { data, error } = await caller.rpc("import_orders", { p_rows: rows });
    if (error) throw new UserError(error.message);
    imported = data;
  }
  // Only a full pull (no "since") says which orders ShipStation still has waiting.
  if (!since && pulled.length) {
    const { error } = await caller.rpc("mark_shipstation_seen", { p_order_numbers: pulled.map((o) => o.orderNumber) });
    if (error) throw new UserError(error.message);
  }
  const checks = await checkEventDates(kept, ohq);
  const ids = new Map(kept.map((o) => [o.orderNumber, o.orderId]));
  const dRows = dateRows(checks, ids);
  if (dRows.length) {
    const { error } = await caller.rpc("set_order_event_dates", { p_rows: dRows });
    if (error) throw new UserError(error.message);
  }
  return {
    ok: true,
    orders_in_shipstation: pulled.length,
    orders_for_countries: orders.length,
    ...imported,
    lines_without_sku: withoutSku,
    event_dates: summarize(checks),
  };
}

// A problem worth showing as it is (bad input, a database refusal): answered with 400, not 500.
export class UserError extends Error {}

export async function handle(req: Request, deps: Deps): Promise<Response> {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "Use POST." }, 405);
  const now = deps.now ?? Date.now;
  const started = now();
  try {
    const authHeader = req.headers.get("Authorization") || "";
    if (!authHeader.startsWith("Bearer ")) return json({ error: "You must be signed in." }, 401);
    const caller = deps.callerClient(authHeader);
    let body: Record<string, unknown>;
    try { body = await req.json(); } catch { return json({ error: "Invalid request." }, 400); }
    const action = String(body.action || "");
    const needed = action === "note_changes" ? "manage_users" : "ship";
    if (!["import", "check_dates", "note_changes"].includes(action)) return json({ error: "Unknown action." }, 400);

    const { data: allowed, error: permErr } = await caller.rpc("has_perm", { p: needed });
    if (permErr || allowed !== true) {
      return json({ error: needed === "ship" ? "You don't have permission to import orders. Ask an admin." : "Only an admin can change orders in ShipStation." }, 403);
    }

    if (action === "check_dates") return json(await runCheckDates(caller, deps.ohq()));

    const shipstation = deps.shipstation(started + SHIPSTATION_DEADLINE_MS);
    if (!shipstation) return json({ error: NOT_CONNECTED }, 503);

    if (action === "import") return json(await runImport(caller, shipstation, deps.ohq(), { countries: body.countries, since: body.since }));

    // note_changes
    const apply = body.apply === true;
    if (apply && !deps.writesAllowed) {
      return json({ error: "Writing to ShipStation is switched off. Set the Supabase secret SHIPSTATION_ALLOW_WRITES=true to allow it." }, 403);
    }
    const results = await syncEventDates(shipstation, deps.ohq(), { apply, today: deps.today?.(), now, stopWritingAt: started + STOP_WRITING_AFTER_MS });
    const acted = results.filter((r) => r.outcome !== "skipped").map((r) => ({
      order_number: r.orderNumber, outcome: r.outcome, original_event_date: r.originalDate, event_date: r.ohqStartDate,
      field: r.plan && "slot" in r.plan ? r.plan.slot : null, value: r.plan?.action === "write" ? r.plan.value : null, detail: r.detail ?? null,
    }));
    return json({ ok: true, apply, open_pack_orders: results.length, results: acted });
  } catch (e) {
    return json({ error: (e as Error).message || "Something went wrong." }, e instanceof UserError ? 400 : 500);
  }
}
