// Run with: node tests/logic.test.js
const L = require('../js/logic.js');
const assert = require('assert');
let t = 0;
const ctx = { user: 'staff', isAdmin: false, now: () => new Date(Date.UTC(2026, 0, 1, 0, 0, t++)).toISOString(), newId: () => 'id' + (t++) };
const admin = { ...ctx, user: 'admin', isAdmin: true };
const s = L.emptyState();
const throws = (fn, re) => assert.throws(fn, (e) => { assert.match(e.message, re); return true; });

// items and categories (one field; "kind" was dropped)
const kb = L.createItem(s, { sku: 'PZ-KB', name: 'Keyboard', category: 'Partner prizes', reorder_level: '5', opening_qty: '20' }, ctx).item;
assert.strictEqual(kb.category, 'prizes'); assert.ok(!('kind' in kb));
const stk = L.createItem(s, { sku: 'PR-STK', name: 'Sticker', category: 'print material', opening_qty: '1000', reorder_level: 100 }, ctx).item;
const ban = L.createItem(s, { sku: 'EV-BAN', name: 'Banner', category: 'Event supplies', opening_qty: 4, reorder_level: 1 }, ctx).item;
assert.deepStrictEqual(Object.values(L.CATEGORIES), ['Partner prizes', 'Print material', 'Partner swag', 'Other consumables', 'Event supplies']);
assert.strictEqual(L.normalizeCategory('Partner swag'), 'swag');
assert.strictEqual(L.normalizeCategory('partner stickers'), 'swag');
assert.strictEqual(L.normalizeCategory('Other consumables'), 'consumables');
assert.strictEqual(L.normalizeCategory('consumables'), 'consumables');
assert.strictEqual(L.normalizeCategory('devices'), 'prizes');
throws(() => L.createItem(s, { sku: 'pz-kb', name: 'x', category: 'prizes' }, ctx), /already exists/);
throws(() => L.createItem(s, { sku: 'Z', name: 'x', category: '' }, ctx), /choose a category/);
throws(() => L.createItem(s, { sku: 'Z', name: 'x', category: 'furniture' }, ctx), /Category must be/);

// packing & shipping
const shipped = L.recordBatch(s, { type: 'ship', reference: 'ORD-1', party: 'Hack Delhi', lines: [{ item_id: kb.id, quantity: 2 }, { item_id: stk.id, quantity: 300 }, { item_id: ban.id, quantity: 3 }] }, ctx);
assert.deepStrictEqual(shipped.map((m) => m.balance_after), [18, 700, 1]);
assert.ok(shipped.every((m) => m.batch_id === shipped[0].batch_id));
throws(() => L.recordBatch(s, { type: 'ship', lines: [{ item_id: kb.id, quantity: 1 }] }, ctx), /Order number is required/);
const before = JSON.stringify(s);
throws(() => L.recordBatch(s, { type: 'ship', reference: 'ORD-2', lines: [{ item_id: stk.id, quantity: 1 }, { item_id: kb.id, quantity: 999 }] }, ctx), /Line 2: Not enough stock for "Keyboard": 18 pcs available, 999 requested/);
throws(() => L.recordBatch(s, { type: 'ship', reference: 'ORD-3', lines: [{ item_id: kb.id, quantity: 1 }, { item_id: kb.id, quantity: 1 }] }, ctx), /Line 2: this item is already in the list/);
throws(() => L.recordBatch(s, { type: 'ship', reference: 'ORD-4', lines: [{ item_id: kb.id, quantity: '2.5' }] }, ctx), /Line 1: Quantity must be a whole number/);
throws(() => L.recordBatch(s, { type: 'ship', reference: 'ORD-5', lines: [] }, ctx), /Add at least one item/);
assert.strictEqual(JSON.stringify(s), before, 'failed batches must not change anything');

// inward
const po = L.recordBatch(s, { type: 'inward', reason: 'Purchase order', reference: 'PO-9', lines: [{ item_id: stk.id, quantity: 500 }] }, ctx)[0];
throws(() => L.recordBatch(s, { type: 'inward', reason: 'Purchase order', lines: [{ item_id: stk.id, quantity: 5 }] }, ctx), /Purchase order number is required/);
throws(() => L.recordBatch(s, { type: 'inward', lines: [{ item_id: stk.id, quantity: 5 }] }, ctx), /where the material is coming from/);
throws(() => L.recordBatch(s, { type: 'inward', reason: 'Event return', lines: [{ item_id: stk.id, quantity: 5 }] }, ctx), /not an event supply/);
L.recordBatch(s, { type: 'inward', reason: 'Event return', reference: 'ORD-1', lines: [{ item_id: ban.id, quantity: 2 }] }, ctx);
let lv = (sku) => L.stockLevels(s).find((i) => i.sku === sku);
assert.deepStrictEqual([lv('EV-BAN').on_hand, lv('EV-BAN').out_at_events], [3, 1]);

// scrap + count
L.recordBatch(s, { type: 'scrap', reason: 'Outdated', note: '2025 design', lines: [{ item_id: stk.id, quantity: 200 }] }, ctx);
throws(() => L.recordBatch(s, { type: 'scrap', lines: [{ item_id: stk.id, quantity: 1 }] }, ctx), /why this material is being scrapped/);
throws(() => L.recordBatch(s, { type: 'adjust', lines: [{ item_id: stk.id, quantity: 1 }] }, ctx), /Unknown entry type/);
const adj = L.recordMovement(s, { item_id: stk.id, type: 'adjust', quantity: 990 }, ctx);
assert.deepStrictEqual([adj.qty_change, adj.reason], [-10, 'Physical count']);

// reversals: admin only
throws(() => L.reverseMovement(s, po.id, '', ctx), /Only an admin/);
const rev = L.reverseMovement(s, po.id, 'typo', admin);
assert.deepStrictEqual([rev.qty_change, rev.balance_after], [-500, 490]);
throws(() => L.reverseMovement(s, po.id, '', admin), /already been reversed/);
throws(() => L.reverseMovement(s, rev.id, '', admin), /cannot itself/);
L.reverseMovement(s, shipped[2].id, '', admin); // banner ship reversed
assert.deepStrictEqual([lv('EV-BAN').on_hand, lv('EV-BAN').out_at_events], [6, 0]);

// ledger invariant: balance_after matches running sum
const run = {};
for (const m of s.movements) { run[m.item_id] = (run[m.item_id] || 0) + m.qty_change; assert.strictEqual(run[m.item_id], m.balance_after); }

// import (all or nothing)
const snap = JSON.stringify(s);
throws(() => L.importItems(s, [{ sku: 'A', name: 'A', category: 'consumables', opening_qty: '5' }, { sku: 'B', name: 'B', category: 'posters' }], ctx), /Row 2: Category must be/);
assert.strictEqual(JSON.stringify(s), snap);
const { rows, unknownHeaders } = L.rowsFromCSV('Item Code,Item Name,Category,Qty,Colour\r\n"X-1","Box, small",Consumables,"10",red\n\n');
assert.deepStrictEqual(rows, [{ sku: 'X-1', name: 'Box, small', category: 'Consumables', opening_qty: '10' }]);
assert.deepStrictEqual(unknownHeaders, ['Colour']);
assert.strictEqual(L.rowsFromCSV(L.CSV_TEMPLATE).rows.length, 5);
assert.ok(L.toCSV([{ a: '=SUM(A1)' }], [{ label: 'a', value: 'a' }]).includes("'=SUM"));
assert.ok(L.toCSV([{ a: '\t=1+1' }], [{ label: 'a', value: 'a' }]).includes("'\t=1+1"));   // leading tab neutralised
assert.ok(L.toCSV([{ a: '\r=1+1' }], [{ label: 'a', value: 'a' }]).includes("'\r=1+1"));   // leading carriage return too
assert.ok(!L.toCSV([{ a: 'Hello' }], [{ label: 'a', value: 'a' }]).includes("'Hello"));


// product list
const ps = L.emptyState();
L.addProduct(ps, { sku: '  Cloudflare   Sticker ' }, ctx);
assert.deepStrictEqual([ps.products[0].sku, ps.products[0].name], ['Cloudflare Sticker', 'Cloudflare Sticker']);
throws(() => L.addProduct(ps, { sku: 'cloudflare sticker' }, ctx), /already in the list/);
throws(() => L.addProduct(ps, { sku: ' ' }, ctx), /SKU is required/);
throws(() => L.removeProduct(ps, ps.products[0].id, ctx), /Only an admin/);
throws(() => L.importProducts(ps, [{ sku: 'X' }], ctx), /Only an admin/);
assert.strictEqual(L.importProducts(ps, [{ sku: 'X1', name: 'X one' }, { sku: ' x1 ' }, { sku: 'cloudflare sticker' }, { sku: '' }, { sku: 'X2' }], admin), 2);
L.removeProduct(ps, ps.products.find((p) => p.sku === 'X2').id, admin);
throws(() => L.removeProduct(ps, 'nope', admin), /not found/);
L.createItem(ps, { sku: 'PR-BC', name: 'Business card', category: 'print' }, ctx);
assert.ok(L.findProduct(ps, 'pr-bc'), 'new items are added to the product list');
L.createItem(ps, { sku: 'Cloudflare Sticker', name: 'Cloudflare Sticker', category: 'print' }, ctx);
assert.strictEqual(ps.products.filter((p) => p.sku.toLowerCase() === 'cloudflare sticker').length, 1, 'no duplicate product');
const r2 = L.rowsFromCSV('Product Name,Product SKU,Size\nA name,A-SKU,small\n');
assert.deepStrictEqual(r2.rows, [{ name: 'A name', sku: 'A-SKU' }]);

// orders: same rules as the database tests
{
  const o = L.emptyState();
  const okb = L.createItem(o, { sku: 'PZ-KB', name: 'Keyboard', category: 'prizes', opening_qty: 20 }, ctx).item;
  const ostk = L.createItem(o, { sku: 'PR-STK', name: 'Sticker', category: 'print', opening_qty: 500 }, ctx).item;
  L.addProduct(o, { sku: 'Winner Pin' }, ctx, 'csv');
  const r1 = L.importOrders(o, [
    { order_number: 'SS-1001', order_date: '2026-11-18', event: 'HackIndia', country: 'IN', sku: 'pz-kb', name: 'Keyboard', quantity: '2' },
    { order_number: 'SS-1001', sku: 'PR-STK', quantity: 10 },
    { order_number: 'SS-1001', sku: 'PZ-KB', quantity: 1 },
    { order_number: 'ss-1002', sku: 'SHIP Sticker', quantity: 5 },
    { order_number: 'ss-1002', sku: 'winner pin', quantity: 1 },
  ], ctx);
  assert.deepStrictEqual(r1, { added: 2, skipped: 0, lines: 4, addresses: 0 });
  assert.deepStrictEqual(L.importOrders(o, [{ order_number: 'SS-1001', sku: 'X', quantity: 1 }, { order_number: 'SS-1003', sku: 'PZ-KB', quantity: 1 }], ctx), { added: 1, skipped: 1, lines: 1, addresses: 0 });
  throws(() => L.importOrders(o, [{ order_number: 'A', sku: 'PZ-KB', quantity: 1 }, { order_number: 'B', sku: 'PZ-KB', quantity: 'two' }], ctx), /Row 2 \(order B\): quantity must be a whole number/);
  throws(() => L.importOrders(o, [{ order_number: 'A', sku: 'PZ-KB', quantity: 0 }], ctx), /more than 0/);
  throws(() => L.importOrders(o, [{ order_number: 'A', sku: '', quantity: 1 }], ctx), /SKU is missing/);
  throws(() => L.importOrders(o, [{ order_number: 'A', order_date: '2026-02-30', sku: 'X', quantity: 1 }], ctx), /not a valid date/);
  throws(() => L.importOrders(o, [], ctx), /no order lines/);
  assert.strictEqual(o.orders.length, 3);
  const sum = (n) => L.orderSummaries(o).find((x) => x.order_number === n);
  const o1 = sum('SS-1001'), o2 = sum('ss-1002');
  assert.strictEqual(o1.requested, 13); assert.strictEqual(o1.line_count, 2); assert.strictEqual(o1.progress, 'open');
  assert.strictEqual(o2.unmatched_lines, 1);  // "winner pin" matches the product list; "SHIP Sticker" doesn't
  throws(() => L.matchSku(o, 'SHIP Sticker', 'nope', ctx), /not in the product list/);
  L.matchSku(o, 'SHIP Sticker', 'pr-stk', ctx);
  assert.strictEqual(L.orderLineStatus(o, o2.id)[0].item_name, 'Sticker');
  assert.strictEqual(sum('ss-1002').unmatched_lines, 0);
  L.recordBatch(o, { type: 'ship', order_id: o1.id, reference: 'IGNORED', lines: [{ item_id: okb.id, quantity: 1 }] }, ctx);
  assert.strictEqual(o.movements.at(-1).reference, 'SS-1001'); assert.strictEqual(o.movements.at(-1).order_id, o1.id);
  assert.strictEqual(sum('SS-1001').progress, 'partly_packed');
  throws(() => L.recordBatch(o, { type: 'inward', reason: 'Purchase order', reference: 'PO', order_id: o1.id, lines: [{ item_id: okb.id, quantity: 1 }] }, ctx), /Only packing & shipping/);
  throws(() => L.recordBatch(o, { type: 'ship', order_id: 'nope', lines: [{ item_id: okb.id, quantity: 1 }] }, ctx), /Order not found/);
  L.recordBatch(o, { type: 'ship', order_id: o1.id, lines: [{ item_id: okb.id, quantity: 2 }, { item_id: ostk.id, quantity: 10 }] }, ctx);
  assert.strictEqual(sum('SS-1001').progress, 'packed'); assert.strictEqual(sum('SS-1001').shipped, 13);
  L.setOrderStatus(o, o2.id, 'cancelled', ctx);
  assert.strictEqual(sum('ss-1002').progress, 'cancelled');
  throws(() => L.recordBatch(o, { type: 'ship', order_id: o2.id, lines: [{ item_id: ostk.id, quantity: 5 }] }, ctx), /is cancelled/);
  L.setOrderStatus(o, o2.id, 'open', ctx);
  throws(() => L.setOrderStatus(o, o2.id, 'done', ctx), /Unknown order status/);
  throws(() => L.deleteOrder(o, o2.id, ctx), /Only an admin/);
  throws(() => L.deleteOrder(o, o1.id, admin), /already been packed/);
  const rev = L.reverseMovement(o, o.movements.at(-1).id, null, admin);
  assert.strictEqual(rev.order_id, o1.id); assert.strictEqual(sum('SS-1001').progress, 'partly_packed');
  L.deleteOrder(o, o2.id, admin);
  assert.ok(!o.order_lines.some((l) => l.order_id === o2.id));
  // ship-to details: added on re-import of an existing order, latest export wins, lines untouched
  const before = o.order_lines.length;
  const r3 = L.importOrders(o, [
    { order_number: 'SS-1001', sku: 'PZ-KB', quantity: 9, ship_name: 'Asha  Rao', address1: '12 MG Road', city: 'Bengaluru', postal_code: '560001' },
    { order_number: 'SS-1001', sku: 'PR-STK', quantity: 1, phone: '+91 98000 00000' },
  ], ctx);
  assert.deepStrictEqual(r3, { added: 0, skipped: 1, lines: 0, addresses: 1 });
  assert.strictEqual(o.order_lines.length, before);
  const ad = L.orderAddress(o, o1.id);
  assert.strictEqual(ad.name, 'Asha Rao'); assert.strictEqual(ad.phone, '+91 98000 00000');
  assert.deepStrictEqual(L.labelLines(ad, sum('SS-1001')), ['Asha Rao', 'HackIndia', '12 MG Road', 'Bengaluru, 560001', 'IN', 'Phone: +91 98000 00000']);
  L.importOrders(o, [{ order_number: 'SS-1001', sku: 'PZ-KB', quantity: 1, ship_name: 'Asha Rao', address1: 'New address', city: 'Mysuru' }], ctx);
  assert.strictEqual(L.orderAddress(o, o1.id).address1, 'New address'); assert.strictEqual(L.orderAddress(o, o1.id).phone, null);
  assert.strictEqual(o.order_addresses.length, 1);
  // reading a ShipStation-style export
  const table = L.parseCSV('Order - Number,Date - Order Date,Item - SKU,Item - Name,Item - Qty,Ship To - Country,Ship To - Company,Ship To - Name,Ship To - Address 1,Ship To - City,Ship To - State,Ship To - Postal Code,Ship To - Phone\n' +
    '1001,11/18/2026 10:15 AM,PZ-KB,Keyboard,2,IN,HackIndia,Asha Rao,12 MG Road,Bengaluru,KA,560001,98000\n1001,11/18/2026,PR-STK,Sticker,10,IN,HackIndia,,,,,,\n2001,11/19/2026,PZ-KB,Keyboard,1,US,Hack NY,X,Y,Z,,,\n,,,,,,,,,,,,\n');
  const map = L.guessOrderColumns(table[0]);
  assert.deepStrictEqual(map, { order_number: 0, sku: 2, quantity: 4, name: 3, order_date: 1, event: 6, country: 5,
    ship_name: 7, address1: 8, address2: -1, address3: -1, city: 9, state: 10, postal_code: 11, phone: 12 });
  const read = L.orderRowsFromTable(table, map, { countries: L.INDIA });
  assert.strictEqual(read.rows.length, 2); assert.strictEqual(read.otherCountry, 1);
  assert.strictEqual(read.rows[0].order_date, '2026-11-18'); assert.strictEqual(read.rows[0].event, 'HackIndia');
  assert.strictEqual(read.rows[0].ship_name, 'Asha Rao'); assert.strictEqual(read.rows[0].postal_code, '560001'); assert.ok(!('city' in read.rows[1]));
  assert.strictEqual(L.parseOrderDate('18/11/2026'), '2026-11-18');
  assert.strictEqual(L.parseOrderDate('2026-11-18T10:00:00Z'), '2026-11-18');
  assert.strictEqual(L.parseOrderDate('soon'), null);
  // demo states saved before orders existed still work
  const old = { items: [], movements: [], products: [], seq: 0 };
  assert.deepStrictEqual(L.orderSummaries(old), []);
}

// editing items: every detail incl. the code; history, product list and order matches follow
{
  const e = L.emptyState();
  const it = L.createItem(e, { sku: 'PZ-KB', name: 'Keyboard', category: 'prizes', opening_qty: 5 }, ctx).item;
  L.createItem(e, { sku: 'PR-STK', name: 'Sticker', category: 'print' }, ctx);
  L.importOrders(e, [{ order_number: 'SS-1', sku: 'pz-kb', quantity: 1 }], ctx);
  L.updateItem(e, it.id, { sku: ' PZ-KB-120 ', name: 'Keyboard K120', category: 'Partner swag', reorder_level: 2 }, ctx);
  assert.deepStrictEqual([it.sku, it.name, it.category, it.reorder_level], ['PZ-KB-120', 'Keyboard K120', 'swag', 2]);
  assert.strictEqual(L.stockLevels(e).find((x) => x.id === it.id).on_hand, 5);                      // history kept
  assert.deepStrictEqual(e.products.map((p) => p.sku).sort(), ['PR-STK', 'PZ-KB-120']);              // product renamed
  assert.deepStrictEqual(e.sku_matches.map((m) => [m.external_sku, m.our_sku]), [['PZ-KB', 'PZ-KB-120']]);  // order code kept matching
  throws(() => L.updateItem(e, it.id, { sku: 'pr-stk' }, ctx), /Another item already uses the code "pr-stk"/);
  throws(() => L.updateItem(e, it.id, { sku: '' }, ctx), /SKU\) is required/);
  throws(() => L.updateItem(e, it.id, { category: 'furniture' }, ctx), /Category must be/);
  L.setItemActive(e, it.id, false); assert.strictEqual(it.is_active, false);
  L.setItemActive(e, it.id, true); assert.strictEqual(it.is_active, true);
}
// permissions: old "manage_items" becomes three; admins always have everything
assert.deepStrictEqual(L.upgradePerms(['ship', 'manage_items']).sort(), ['add_items', 'archive_items', 'edit_items', 'ship']);
assert.deepStrictEqual(L.effectivePerms('admin', []).sort(), L.ROLE_PERMS.admin.slice().sort());
assert.deepStrictEqual(L.effectivePerms('staff', ['add_items']), ['add_items']);
assert.ok(!L.PERMISSIONS.some((p) => p[0] === 'manage_items'));
// event dates from OHQ (Hack Day pack orders): "moved" only when both dates are known and differ
{
  const ev = L.sampleState('demo');
  ev.orders[0].ohq_event_id = '16020'; ev.orders[0].original_event_date = '2026-12-16'; ev.orders[0].event_date = '2027-01-09';
  ev.orders[1].ohq_event_id = '16021'; ev.orders[1].original_event_date = '2026-12-20'; ev.orders[1].event_date = '2026-12-20';
  assert.deepStrictEqual(L.orderSummaries(ev).map((x) => x.event_date_changed), [true, false]);
  ev.orders[0].event_date = null;
  assert.strictEqual(L.orderSummaries(ev)[0].event_date_changed, false);
  // a cancelled event in OHQ is flagged (either spelling); other statuses aren't
  ev.orders[0].ohq_event_status = 'cancelled'; ev.orders[1].ohq_event_status = 'approved';
  assert.deepStrictEqual(L.orderSummaries(ev).map((x) => x.event_cancelled), [true, false]);
  ev.orders[1].ohq_event_status = 'canceled';
  assert.strictEqual(L.orderSummaries(ev)[1].event_cancelled, true);
}
// shipping deadline: ship at least 10 days before the event (same rule as the Slack alert)
{
  assert.strictEqual(L.shipByDate('2026-12-26'), '2026-12-16');
  assert.strictEqual(L.shipByDate('2026-03-05', 7), '2026-02-26');
  assert.strictEqual(L.shipByDate(null), null);
  const ord = (extra) => ({ status: 'open', progress: 'open', event_date: '2026-12-26', ...extra });
  assert.strictEqual(L.needsShipping(ord(), '2026-12-15'), false);                          // 11 days out
  assert.strictEqual(L.needsShipping(ord(), '2026-12-16'), true);                           // 10 days out
  assert.strictEqual(L.needsShipping(ord({ progress: 'partly_packed' }), '2026-12-30'), true); // event passed, still not packed
  assert.strictEqual(L.needsShipping(ord({ progress: 'packed' }), '2026-12-20'), false);
  assert.strictEqual(L.needsShipping(ord({ status: 'cancelled', progress: 'cancelled' }), '2026-12-20'), false);
  assert.strictEqual(L.needsShipping(ord({ event_cancelled: true }), '2026-12-20'), false);
  assert.strictEqual(L.needsShipping(ord({ event_date: null }), '2026-12-20'), false);
  assert.strictEqual(L.needsShipping(ord(), '2026-12-11', 15), true);                       // lead time from the setting
}
// on order: marked, kept until stock is inwarded (not by an event return), cleared by Undo, overdue after 3 weeks
{
  const st = L.emptyState();
  const it = L.createItem(st, { sku: 'OO-1', name: 'Tape', category: 'consumables', reorder_level: '5', opening_qty: '2' }, ctx).item;
  assert.strictEqual(L.markOrdered(st, it.id, ctx).status, 'marked');
  assert.strictEqual(L.markOrdered(st, it.id, ctx).status, 'already');
  assert.strictEqual(L.onOrderMap(st).get(it.id).ordered_by, 'staff');
  assert.strictEqual(L.clearOrdered(st, it.id, ctx), true);
  assert.strictEqual(L.onOrderMap(st).has(it.id), false);
  L.markOrdered(st, it.id, ctx);
  L.recordMovement(st, { item_id: it.id, type: 'inward', quantity: 10, reason: 'Purchase order', reference: 'PO-1' }, ctx);
  assert.strictEqual(L.onOrderMap(st).has(it.id), false);                    // delivered
  assert.strictEqual(L.markOrdered(st, it.id, ctx).status, 'marked');        // a new order
  const later = new Date(Date.parse(st.reorders.at(-1).ordered_at) + 22 * 86400000).toISOString();
  assert.strictEqual(L.onOrderMap(st, later).get(it.id).overdue, true);
  throws(() => L.markOrdered(st, 'nope', ctx), /doesn't exist/);
}
// sample data is consistent
const demo = L.sampleState('demo');
assert.ok(L.stockLevels(demo).every((i) => i.on_hand >= 0));
assert.deepStrictEqual(L.orderSummaries(demo).map((x) => [x.order_number, x.progress, x.unmatched_lines]), [['ORD-10440', 'packed', 0], ['ORD-10452', 'open', 1]]);
console.log('All logic tests passed.', L.stockLevels(demo).filter((i) => i.out_at_events).map((i) => `${i.sku} out:${i.out_at_events}`).join(' '));
