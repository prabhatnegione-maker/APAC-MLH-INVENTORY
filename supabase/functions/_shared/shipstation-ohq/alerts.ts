// Which open orders need shipping now, and the Slack message that says so.
// Rule: an order should ship at least `leadDays` days before its event (app_settings.ship_lead_days, 10).
// It is due once today is on or after that "ship by" date and it isn't fully packed in the app.

export interface AlertOrder {
  order_number: string;
  event?: string | null;
  status: string;                       // orders.status: open / cancelled
  progress: string;                     // order_summary.progress: open / partly_packed / packed / cancelled
  requested?: number | null;
  shipped?: number | null;
  event_date?: string | null;           // current date in OHQ (YYYY-MM-DD)
  original_event_date?: string | null;
  event_date_changed?: boolean | null;
  event_cancelled?: boolean | null;
  shipstation_seen_at?: string | null;  // when ShipStation last listed it as awaiting
}

export interface DueOrder {
  order_number: string;
  event: string | null;
  event_date: string;
  ship_by: string;
  days_to_event: number;                // negative once the event has passed
  requested: number;
  shipped: number;
  moved_from: string | null;
  awaiting_in_shipstation: boolean;
}

export interface DueReport {
  today: string;
  lead_days: number;
  due: DueOrder[];                                              // sorted by event date
  cancelled: { order_number: string; event: string | null; event_date: string | null }[];
  no_event_date: number;                                        // open orders we can't check
}

const DAY = 86_400_000;
const toDay = (iso: string) => Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10));
export const addDays = (iso: string, n: number) => new Date(toDay(iso) + n * DAY).toISOString().slice(0, 10);
export const daysBetween = (from: string, to: string) => Math.round((toDay(to) - toDay(from)) / DAY);

/** `pulledAt`: when this sync's ShipStation pull started; orders ShipStation listed since then are still waiting there. */
export function dueOrders(orders: AlertOrder[], opts: { today: string; leadDays: number; pulledAt?: string | null }): DueReport {
  const { today, leadDays } = opts;
  const pulled = opts.pulledAt ? Date.parse(opts.pulledAt) : null;
  const open = orders.filter((o) => o.status === "open" && (o.progress === "open" || o.progress === "partly_packed"));
  const report: DueReport = { today, lead_days: leadDays, due: [], cancelled: [], no_event_date: 0 };
  for (const o of open) {
    if (o.event_cancelled) {
      report.cancelled.push({ order_number: o.order_number, event: o.event ?? null, event_date: o.event_date ?? null });
      continue;
    }
    if (!o.event_date || !/^\d{4}-\d{2}-\d{2}$/.test(o.event_date)) { report.no_event_date += 1; continue; }
    const shipBy = addDays(o.event_date, -leadDays);
    if (today < shipBy) continue;
    report.due.push({
      order_number: o.order_number,
      event: o.event ?? null,
      event_date: o.event_date,
      ship_by: shipBy,
      days_to_event: daysBetween(today, o.event_date),
      requested: Number(o.requested ?? 0),
      shipped: Number(o.shipped ?? 0),
      moved_from: o.event_date_changed && o.original_event_date ? o.original_event_date : null,
      awaiting_in_shipstation: pulled === null ? true : !!(o.shipstation_seen_at && Date.parse(o.shipstation_seen_at) >= pulled),
    });
  }
  report.due.sort((a, b) => a.event_date.localeCompare(b.event_date) || a.order_number.localeCompare(b.order_number));
  return report;
}

// Slack mrkdwn: only &, < and > need escaping; order numbers and event names come from ShipStation.
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const short = (iso: string) => new Date(toDay(iso)).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
const long = (iso: string) => new Date(toDay(iso)).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
const plural = (n: number, one: string, many = one + "s") => `${n} ${n === 1 ? one : many}`;

function when(o: DueOrder) {
  if (o.days_to_event < 0) return `event was ${long(o.event_date)} (${plural(-o.days_to_event, "day")} ago)`;
  if (o.days_to_event === 0) return `event is *today* (${long(o.event_date)})`;
  return `event ${long(o.event_date)} (in ${plural(o.days_to_event, "day")})`;
}

/** The Slack message, or null when nothing needs attention (no message is sent). */
export function slackMessage(r: DueReport, appUrl: string): { text: string } | null {
  if (!r.due.length && !r.cancelled.length) return null;
  const lines: string[] = [`:truck: *Orders to ship* · ${long(r.today)}`];
  if (r.due.length) {
    lines.push("", `*${plural(r.due.length, "order")} within ${r.lead_days} days of the event and not fully packed:*`);
    for (const o of r.due) {
      const bits = [when(o), `ship by ${short(o.ship_by)}`, `${o.shipped.toLocaleString("en-IN")}/${o.requested.toLocaleString("en-IN")} packed`];
      if (o.moved_from) bits.push(`date moved from ${short(o.moved_from)}`);
      lines.push(`• \`${esc(o.order_number)}\`${o.event ? ` ${esc(o.event)}` : ""} · ${bits.join(" · ")}`);
      if (!o.awaiting_in_shipstation) lines.push("    :warning: No longer awaiting in ShipStation (shipped or cancelled there?) but not packed in the app.");
    }
  }
  if (r.cancelled.length) {
    lines.push("", `*:no_entry: Event cancelled in OHQ: check before shipping:*`);
    for (const c of r.cancelled) lines.push(`• \`${esc(c.order_number)}\`${c.event ? ` ${esc(c.event)}` : ""}${c.event_date ? ` · was ${short(c.event_date)}` : ""}`);
  }
  if (r.no_event_date) lines.push("", `_${plural(r.no_event_date, "other open order")} ${r.no_event_date === 1 ? "has" : "have"} no event date, so ${r.no_event_date === 1 ? "it isn't" : "they aren't"} checked._`);
  lines.push("", `<${appUrl.replace(/\/$/, "")}/#/orders|Open Orders in APAC Inventory>`);
  return { text: lines.join("\n") };
}
