import { checkOrderEventDate, type DateCheckResult } from "./date-check.ts";
import { planCustomFieldWrite, type CustomFieldPlan } from "./custom-fields.ts";
import type { OhqClient } from "./ohq.ts";
import type { ListOrdersParams, ShipStationClient } from "./shipstation.ts";
import type { ShipStationOrder } from "./types.ts";

export const DEFAULT_ORDER_NUMBER_PREFIX = "CM-EP-";
export const EDITABLE_STATUSES = ["awaiting_shipment", "on_hold"] as const;

export interface PullOrdersOptions extends Omit<ListOrdersParams, "orderStatus"> {
  statuses?: readonly string[];
  orderNumberPrefix?: string | null;
}

export async function pullOrders(shipstation: ShipStationClient, options: PullOrdersOptions = {}): Promise<ShipStationOrder[]> {
  const { statuses, orderNumberPrefix = DEFAULT_ORDER_NUMBER_PREFIX, ...params } = options;
  const orders: ShipStationOrder[] = [];
  const seen = new Set<number>();
  for (const status of statuses?.length ? statuses : [undefined]) {
    for await (const order of shipstation.listOrders({ ...params, orderStatus: status })) {
      if (orderNumberPrefix && !order.orderNumber?.startsWith(orderNumberPrefix)) continue;
      if (seen.has(order.orderId)) continue;
      seen.add(order.orderId);
      orders.push(order);
    }
  }
  return orders;
}

export interface CheckDatesOptions {
  concurrency?: number;
}

export async function checkEventDates(orders: ShipStationOrder[], ohq: OhqClient, options: CheckDatesOptions = {}): Promise<DateCheckResult[]> {
  const concurrency = Math.max(1, options.concurrency ?? 4);
  const results: DateCheckResult[] = new Array(orders.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(concurrency, orders.length) }, async () => {
    while (next < orders.length) {
      const index = next++;
      results[index] = await checkOrderEventDate(orders[index], ohq);
    }
  }));
  return results;
}

export type SyncOutcome = "skipped" | "would_write" | "would_clear" | "written" | "cleared" | "blocked" | "not_editable" | "write_limit" | "time_limit" | "failed";

export interface SyncResult extends DateCheckResult {
  plan: CustomFieldPlan | null;
  outcome: SyncOutcome;
  detail?: string;
}

export interface SyncOptions extends PullOrdersOptions {
  apply?: boolean;
  maxWrites?: number;
  /** Epoch ms: no new write starts after this, so the run can report back before the request times out. */
  stopWritingAt?: number;
  now?: () => number;
  today?: string;
  concurrency?: number;
  onResult?: (result: SyncResult) => void;
}

// Small on purpose: each write is two ShipStation calls, and ShipStation allows 40 a minute per key,
// shared with Zoho's hourly import. Admins run it again for the rest.
export const DEFAULT_MAX_WRITES = 10;

export function todayIso(timeZone = "America/New_York", now = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

export async function syncEventDates(shipstation: ShipStationClient, ohq: OhqClient, options: SyncOptions = {}): Promise<SyncResult[]> {
  const { apply = false, maxWrites = DEFAULT_MAX_WRITES, stopWritingAt = Infinity, now = Date.now, today = todayIso(), concurrency, onResult, ...pull } = options;
  const editable = new Set<string>(EDITABLE_STATUSES);
  const orders = await pullOrders(shipstation, { statuses: EDITABLE_STATUSES, ...pull });
  const checks = await checkEventDates(orders, ohq, { concurrency });
  const results: SyncResult[] = [];
  let writes = 0;

  for (const [i, check] of checks.entries()) {
    const listed = orders[i];
    const report = (r: SyncResult) => { results.push(r); onResult?.(r); };
    if (check.status !== "changed" && check.status !== "unchanged") {
      report({ ...check, plan: null, outcome: "skipped", detail: check.status });
      continue;
    }
    const plan = planCustomFieldWrite(listed.advancedOptions, { changed: check.changed, newDate: check.ohqStartDate, today });
    if (plan.action === "none") { report({ ...check, plan, outcome: "skipped", detail: plan.reason }); continue; }
    if (plan.action === "blocked") { report({ ...check, plan, outcome: "blocked", detail: "all three custom fields hold other text" }); continue; }
    if (!apply) { report({ ...check, plan, outcome: plan.action === "write" ? "would_write" : "would_clear" }); continue; }
    if (writes >= maxWrites) { report({ ...check, plan, outcome: "write_limit" }); continue; }
    if (now() >= stopWritingAt) { report({ ...check, plan, outcome: "time_limit" }); continue; }

    try {
      const live = await shipstation.getOrder(listed.orderId);
      if (live.orderNumber !== listed.orderNumber || !editable.has(live.orderStatus)) {
        report({ ...check, plan, outcome: "not_editable", detail: live.orderStatus });
        continue;
      }
      const livePlan = planCustomFieldWrite(live.advancedOptions, { changed: check.changed, newDate: check.ohqStartDate, today });
      if (livePlan.action === "none") { report({ ...check, plan: livePlan, outcome: "skipped", detail: livePlan.reason }); continue; }
      if (livePlan.action === "blocked") { report({ ...check, plan: livePlan, outcome: "blocked", detail: "all three custom fields hold other text" }); continue; }
      const value = livePlan.action === "write" ? livePlan.value : "";
      const advancedOptions = { ...(live.advancedOptions ?? {}), [livePlan.slot]: value };
      writes += 1;
      const saved = await shipstation.upsertOrder({ ...live, advancedOptions });
      const ok = saved.orderId === live.orderId && (saved.advancedOptions?.[livePlan.slot] ?? "") === value;
      report({ ...check, plan: livePlan, outcome: ok ? (livePlan.action === "write" ? "written" : "cleared") : "failed", detail: ok ? undefined : "ShipStation did not confirm the new value" });
    } catch (error) {
      report({ ...check, plan, outcome: "failed", detail: (error as Error).message });
    }
  }
  return results;
}
