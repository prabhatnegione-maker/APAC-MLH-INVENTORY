// The weekly Slack message of items that are low or out of stock, with a "Mark as ordered" button each,
// and how a button click changes that message. Shared by scheduled-sync (posts it) and slack-actions
// (handles the clicks). Rule: items on order are left out until stock is inwarded; after 3 weeks without a
// delivery they come back, flagged.

export interface StockRow {
  id: string; sku: string; name: string; unit?: string | null; category?: string | null;
  on_hand: number; reorder_level: number; status: string; is_active?: boolean;
}
export interface OnOrderRow { item_id: string; ordered_at: string; ordered_by: string; overdue: boolean }

const CATEGORY: Record<string, string> = {
  prizes: "Partner prizes", print: "Print material", swag: "Partner swag", consumables: "Other consumables", event_supplies: "Event supplies",
};
export const MAX_ITEMS = 40;   // Slack allows 50 blocks per message
export const ITEM_BLOCK = "item:";
export const ORDERED_MARK = "\n:white_check_mark: ";

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const day = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "Asia/Kolkata" });
const longDay = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "Asia/Kolkata" });

/** Low/out-of-stock active items that need ordering: not on order, or on order 3+ weeks without delivery. */
export function itemsToOrder(stock: StockRow[], onOrder: OnOrderRow[]) {
  const orders = new Map(onOrder.map((o) => [o.item_id, o]));
  return stock
    .filter((s) => s.is_active !== false && (s.status === "low" || s.status === "out"))
    .filter((s) => !orders.has(s.id) || orders.get(s.id)!.overdue)
    .map((s) => ({ ...s, overdue_order: orders.get(s.id) ?? null }))
    .sort((a, b) => (a.status === b.status ? a.name.localeCompare(b.name) : a.status === "out" ? -1 : 1));
}

export const markButton = (itemId: string) => ({
  type: "button", action_id: "mark_ordered", value: itemId, style: "primary", text: { type: "plain_text", text: "Mark as ordered" },
});
export const undoButton = (itemId: string) => ({
  type: "button", action_id: "undo_ordered", value: itemId, text: { type: "plain_text", text: "Undo" },
});

export function lowStockMessage(items: ReturnType<typeof itemsToOrder>, opts: { appUrl: string; nowIso: string }) {
  if (!items.length) return null;
  const app = opts.appUrl.replace(/\/$/, "");
  const shown = items.slice(0, MAX_ITEMS);
  const blocks: unknown[] = [
    { type: "header", text: { type: "plain_text", text: `📦 Low stock this week · ${longDay(opts.nowIso)}` } },
    { type: "section", text: { type: "mrkdwn", text: `*${items.length} item${items.length === 1 ? " is" : "s are"} low or out of stock and not on order.* Once you've placed the order, click *Mark as ordered*: the item then stays off this list until the stock is inwarded (or 3 weeks pass).` } },
    { type: "divider" },
  ];
  for (const i of shown) {
    const state = i.status === "out" ? ":red_circle: *Out of stock*" : ":large_orange_circle: *Low*";
    let text = `*${esc(i.name)}*  \`${esc(i.sku)}\`\n${state} · ${i.on_hand.toLocaleString("en-IN")} ${esc(i.unit || "pcs")} left · reorder at ${i.reorder_level.toLocaleString("en-IN")}${i.category && CATEGORY[i.category] ? ` · ${CATEGORY[i.category]}` : ""}`;
    if (i.overdue_order) text += `\n:hourglass: Marked ordered ${day(i.overdue_order.ordered_at)} by ${esc(i.overdue_order.ordered_by)}, still not delivered after 3 weeks.`;
    blocks.push({ type: "section", block_id: `${ITEM_BLOCK}${i.id}`, text: { type: "mrkdwn", text }, accessory: markButton(i.id) });
  }
  const more = items.length - shown.length;
  blocks.push({ type: "context", elements: [{ type: "mrkdwn", text: `${more > 0 ? `+${more} more not shown · ` : ""}<${app}/#/inventory?status=attention|Open Inventory in APAC Inventory>` }] });
  return { text: `Low stock this week: ${items.length} item${items.length === 1 ? "" : "s"} to order`, blocks };
}

// ---------- button clicks (slack-actions)
type Block = { type?: string; block_id?: string; text?: { type: string; text: string }; accessory?: unknown; [k: string]: unknown };

/** The message's blocks with one item marked as ordered (by `who`) or back to unmarked. */
export function updateItemBlock(blocks: Block[], itemId: string, change: { ordered: true; who: string; at: string } | { ordered: false }): Block[] {
  return blocks.map((b) => {
    if (b.block_id !== `${ITEM_BLOCK}${itemId}` || !b.text) return b;
    const base = b.text.text.split(ORDERED_MARK)[0];
    if (change.ordered) {
      return { ...b, text: { ...b.text, text: `${base}${ORDERED_MARK}Marked as ordered by ${change.who} · ${day(change.at)}` }, accessory: undoButton(itemId) };
    }
    return { ...b, text: { ...b.text, text: base }, accessory: markButton(itemId) };
  });
}
