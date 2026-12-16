// The weekly low-stock Slack message, its "Mark as ordered" buttons (slack-actions) and Slack's signature check.
// Run: node --test tests/low-stock.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { itemsToOrder, lowStockMessage, updateItemBlock, type StockRow } from "../supabase/functions/_shared/shipstation-ohq/index.ts";
import { handleAction, slackSignatureOk } from "../supabase/functions/slack-actions/handler.ts";
import { handleScheduled } from "../supabase/functions/scheduled-sync/handler.ts";

const ID = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
const s = (n: number, name: string, status: string, extra: Partial<StockRow> = {}): StockRow =>
  ({ id: ID(n), sku: "SKU-" + n, name, unit: "pcs", category: "print", on_hand: status === "out" ? 0 : 3, reorder_level: 5, status, is_active: true, ...extra });
const NOW = "2026-12-21T04:35:00Z";

test("lists low and out-of-stock items not on order, out first; overdue orders come back", () => {
  const items = itemsToOrder([
    s(1, "Stickers", "low"), s(2, "Banner", "out"), s(3, "Pens", "ok"), s(4, "Flyers", "low"),
    s(5, "Old", "out", { is_active: false }), s(6, "Tape", "low"),
  ], [
    { item_id: ID(4), ordered_at: "2026-12-18T05:00:00Z", ordered_by: "asha (Slack)", overdue: false },   // on order: left out
    { item_id: ID(6), ordered_at: "2026-11-25T05:00:00Z", ordered_by: "ravi@mlh.io", overdue: true },     // 3+ weeks: back
  ]);
  assert.deepEqual(items.map((i) => i.name), ["Banner", "Stickers", "Tape"]);
  assert.equal(items[2].overdue_order?.ordered_by, "ravi@mlh.io");
});

test("the message has one Mark as ordered button per item and escapes names", () => {
  const items = itemsToOrder([s(1, "Stickers <big> & bold", "low"), s(2, "Banner", "out"), s(6, "Tape", "low")],
    [{ item_id: ID(6), ordered_at: "2026-11-25T05:00:00Z", ordered_by: "ravi@mlh.io", overdue: true }]);
  const m = lowStockMessage(items, { appUrl: "https://apacinventory.vercel.app/", nowIso: NOW })!;
  const blocks = m.blocks as any[];
  assert.equal(blocks[0].text.text, "📦 Low stock this week · Mon 21 Dec");
  const rows = blocks.filter((b) => b.block_id?.startsWith("item:"));
  assert.deepEqual(rows.map((b) => [b.block_id, b.accessory.action_id, b.accessory.value]),
    [[`item:${ID(2)}`, "mark_ordered", ID(2)], [`item:${ID(1)}`, "mark_ordered", ID(1)], [`item:${ID(6)}`, "mark_ordered", ID(6)]]);
  assert.match(rows[1].text.text, /\*Stickers &lt;big&gt; &amp; bold\*  `SKU-1`\n:large_orange_circle: \*Low\* · 3 pcs left · reorder at 5 · Print material/);
  assert.match(rows[0].text.text, /:red_circle: \*Out of stock\* · 0 pcs left/);
  assert.match(rows[2].text.text, /:hourglass: Marked ordered 25 Nov by ravi@mlh\.io, still not delivered after 3 weeks\./);
  assert.match(blocks.at(-1).elements[0].text, /<https:\/\/apacinventory\.vercel\.app\/#\/inventory\?status=attention\|Open Inventory/);
  assert.equal(lowStockMessage([], { appUrl: "x", nowIso: NOW }), null);
});

test("a click swaps the button for Undo and notes who; Undo puts it back exactly", () => {
  const m = lowStockMessage(itemsToOrder([s(1, "Stickers", "low")], []), { appUrl: "x", nowIso: NOW })!;
  const marked = updateItemBlock(m.blocks as any, ID(1), { ordered: true, who: "<@U123>", at: NOW });
  const row = marked.find((b) => b.block_id === `item:${ID(1)}`) as any;
  assert.match(row.text.text, /\n:white_check_mark: Marked as ordered by <@U123> · 21 Dec$/);
  assert.equal(row.accessory.action_id, "undo_ordered");
  const undone = updateItemBlock(marked, ID(1), { ordered: false });
  assert.deepEqual(undone, m.blocks);
});

// ---------- slack-actions
const SECRET = "8f742231b10e8888abcd99yyyzzz85a5";
const sign = (ts: string, body: string) => "v0=" + createHmac("sha256", SECRET).update(`v0:${ts}:${body}`).digest("hex");
function click(actionId: string, itemId: string, opts: { ts?: number; sig?: string; blocks?: unknown[] } = {}) {
  const payload = { type: "block_actions", user: { id: "U123ABC", name: "asha" }, response_url: "https://hooks.slack.com/actions/T0/1/abc",
    actions: [{ action_id: actionId, value: itemId }], message: { text: "Low stock", blocks: opts.blocks ?? [] } };
  const body = new URLSearchParams({ payload: JSON.stringify(payload) }).toString();
  const ts = String(opts.ts ?? 1_800_000_000);
  return new Request("http://x", { method: "POST", headers: { "x-slack-request-timestamp": ts, "x-slack-signature": opts.sig ?? sign(ts, body) }, body });
}
function fakes(rpcResult: Record<string, unknown> = {}) {
  const rpcs: { fn: string; args: any }[] = [], replies: { url: string; body: any }[] = [];
  const deps = {
    service: () => ({ rpc: async (fn: string, args: any) => { rpcs.push({ fn, args }); return rpcResult[fn] ?? { data: { status: "marked", ordered_at: NOW, ordered_by: "asha (Slack)" }, error: null }; } }),
    signingSecret: SECRET,
    respond: async (url: string, body: unknown) => { replies.push({ url, body }); return new Response("ok"); },
    nowSeconds: () => 1_800_000_010,
  };
  return { deps, rpcs, replies };
}
const blocksFor = () => (lowStockMessage(itemsToOrder([s(1, "Stickers", "low"), s(2, "Banner", "out")], []), { appUrl: "x", nowIso: NOW })!.blocks);

test("Slack's signature check: right secret and recent only", async () => {
  assert.equal(await slackSignatureOk(SECRET, "1800000000", sign("1800000000", "a=b"), "a=b", 1_800_000_100), true);
  assert.equal(await slackSignatureOk(SECRET, "1800000000", sign("1800000000", "a=b"), "a=c", 1_800_000_100), false);   // body changed
  assert.equal(await slackSignatureOk(SECRET, "1800000000", sign("1800000000", "a=b"), "a=b", 1_800_000_400), false);   // over 5 minutes
  assert.equal(await slackSignatureOk("", "1800000000", "v0=x", "a=b", 1_800_000_000), false);
});

test("Mark as ordered records it in the database as the Slack person and updates the message", async () => {
  const f = fakes();
  const res = await handleAction(click("mark_ordered", ID(1), { blocks: blocksFor() }), f.deps as any);
  assert.equal(res.status, 200);
  assert.deepEqual(f.rpcs, [{ fn: "mark_item_ordered", args: { p_item_id: ID(1), p_by: "asha (Slack)" } }]);
  assert.equal(f.replies[0].url, "https://hooks.slack.com/actions/T0/1/abc");
  assert.equal(f.replies[0].body.replace_original, true);
  const row = f.replies[0].body.blocks.find((b: any) => b.block_id === `item:${ID(1)}`);
  assert.match(row.text.text, /Marked as ordered by <@U123ABC>/);
  assert.equal(f.replies[0].body.blocks.find((b: any) => b.block_id === `item:${ID(2)}`).accessory.action_id, "mark_ordered");   // others untouched
});

test("if someone already marked it, the message says who; Undo clears it", async () => {
  const f = fakes({ mark_item_ordered: { data: { status: "already", ordered_at: NOW, ordered_by: "ravi@mlh.io" }, error: null } });
  await handleAction(click("mark_ordered", ID(1), { blocks: blocksFor() }), f.deps as any);
  assert.match(f.replies[0].body.blocks.find((b: any) => b.block_id === `item:${ID(1)}`).text.text, /by ravi@mlh\.io/);
  const g = fakes({ clear_item_ordered: { data: true, error: null } });
  await handleAction(click("undo_ordered", ID(1), { blocks: f.replies[0].body.blocks }), g.deps as any);
  assert.deepEqual(g.rpcs, [{ fn: "clear_item_ordered", args: { p_item_id: ID(1), p_by: "asha (Slack)" } }]);
  assert.deepEqual(g.replies[0].body.blocks, blocksFor());
});

test("refuses unsigned, stale or tampered requests and ignores anything that isn't our button", async () => {
  for (const req of [click("mark_ordered", ID(1), { sig: "v0=bad" }), click("mark_ordered", ID(1), { ts: 1_799_999_000 })]) {
    const f = fakes();
    assert.equal((await handleAction(req, f.deps as any)).status, 401);
    assert.equal(f.rpcs.length, 0);
  }
  const f = fakes();
  assert.equal((await handleAction(click("mark_ordered", "not-a-uuid"), f.deps as any)).status, 200);
  assert.equal((await handleAction(click("delete_everything", ID(1)), f.deps as any)).status, 200);
  assert.equal(f.rpcs.length, 0);
  assert.equal((await handleAction(click("mark_ordered", ID(1)), { ...f.deps, signingSecret: "" } as any)).status, 503);
});

test("a database refusal is shown only to the person who clicked", async () => {
  const f = fakes({ mark_item_ordered: { data: null, error: { message: "That item doesn't exist or is archived." } } });
  await handleAction(click("mark_ordered", ID(1), { blocks: blocksFor() }), f.deps as any);
  assert.deepEqual(f.replies[0].body, { response_type: "ephemeral", replace_original: false, text: ":warning: Couldn't update APAC Inventory: That item doesn't exist or is archived." });
});

// ---------- scheduled-sync: the weekly post
test("the Monday run posts the low-stock message to Slack and records it", async () => {
  const runs: any[] = [], posts: any[] = [];
  const db = {
    rpc: async (fn: string, a: any) => ({ data: fn === "cron_secret_ok" ? a.p_secret === "s3cret" : null, error: null }),
    from: (t: string) => {
      const q: any = { select: () => q, eq: () => q,
        limit: async () => ({ data: t === "stock_levels" ? [s(1, "Stickers", "low"), s(2, "Banner", "out")] : [{ item_id: ID(2), ordered_at: NOW, ordered_by: "x", overdue: false }], error: null }),
        insert: (row: any) => { runs.push(row); return { select: () => ({ single: async () => ({ data: { id: 1 }, error: null }) }) }; },
        update: (row: any) => ({ eq: async () => { Object.assign(runs[0], row); return { error: null }; } }) };
      return q;
    },
  };
  const res = await handleScheduled(new Request("http://x", { method: "POST", headers: { "x-sync-secret": "s3cret" }, body: '{"low_stock": true}' }), {
    service: () => db, shipstation: () => { throw new Error("no ShipStation for the low-stock post"); }, ohq: () => { throw new Error("no OHQ"); },
    slackWebhook: "https://hooks.slack.com/services/T0/B0/xyz", appUrl: "https://apacinventory.vercel.app",
    postSlack: async (_u: string, p: unknown) => { posts.push(p); return new Response("ok"); }, now: () => Date.parse(NOW),
  } as any);
  assert.deepEqual(await res.json(), { ok: true, kind: "low_stock", items: 1, on_order: 1, slack: "sent" });
  assert.equal(posts[0].blocks.filter((b: any) => b.block_id).length, 1);   // Banner is on order
  assert.equal(runs[0].summary.kind, "low_stock");
  assert.equal(runs[0].ok, true);
});
