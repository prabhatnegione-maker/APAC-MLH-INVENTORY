// Run with: node tests/logic.test.js
const L = require('../js/logic.js');
const assert = require('assert');
let t = 0;
const ctx = { user: 'staff', isAdmin: false, now: () => new Date(Date.UTC(2026, 0, 1, 0, 0, t++)).toISOString(), newId: () => 'id' + (t++) };
const admin = { ...ctx, user: 'admin', isAdmin: true };
const s = L.emptyState();
const throws = (fn, re) => assert.throws(fn, (e) => { assert.match(e.message, re); return true; });

// items, categories, kinds
const kb = L.createItem(s, { sku: 'PZ-KB', name: 'Keyboard', category: 'Partner prizes', kind: 'keyboard', reorder_level: '5', opening_qty: '20' }, ctx).item;
assert.strictEqual(kb.category, 'prizes'); assert.strictEqual(kb.kind, 'Keyboards');
const stk = L.createItem(s, { sku: 'PR-STK', name: 'Sticker', category: 'print material', kind: 'sticker', opening_qty: '1000', reorder_level: 100 }, ctx).item;
assert.strictEqual(stk.kind, 'Stickers');
const ban = L.createItem(s, { sku: 'EV-BAN', name: 'Banner', category: 'Event supplies', kind: 'Banners', opening_qty: 4, reorder_level: 1 }, ctx).item;
assert.strictEqual(L.normalizeCategory('devices'), 'prizes');
assert.strictEqual(L.normalizeItem({ sku: 'x', name: 'x', category: 'consumables', kind: 'Pens' }).kind, 'Pens');
throws(() => L.createItem(s, { sku: 'pz-kb', name: 'x', category: 'prizes', kind: 'x' }, ctx), /already exists/);
throws(() => L.createItem(s, { sku: 'Z', name: 'x', category: 'print', kind: 'Posters' }, ctx), /Stickers, Postcards, Flyers/);
throws(() => L.createItem(s, { sku: 'Z', name: 'x', category: 'consumables' }, ctx), /Kind is required/);
throws(() => L.createItem(s, { sku: 'Z', name: 'x', category: 'furniture', kind: 'x' }, ctx), /Category must be/);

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
throws(() => L.importItems(s, [{ sku: 'A', name: 'A', category: 'consumables', kind: 'Tapes', opening_qty: '5' }, { sku: 'B', name: 'B', category: 'print', kind: 'Posters' }], ctx), /Row 2: Kind for Print material/);
assert.strictEqual(JSON.stringify(s), snap);
const { rows, unknownHeaders } = L.rowsFromCSV('Item Code,Item Name,Category,Sub Category,Qty,Colour\r\n"X-1","Box, small",Consumables,Zipper bags,"10",red\n\n');
assert.deepStrictEqual(rows, [{ sku: 'X-1', name: 'Box, small', category: 'Consumables', kind: 'Zipper bags', opening_qty: '10' }]);
assert.deepStrictEqual(unknownHeaders, ['Colour']);
assert.strictEqual(L.rowsFromCSV(L.CSV_TEMPLATE).rows.length, 4);
assert.ok(L.toCSV([{ a: '=SUM(A1)' }], [{ label: 'a', value: 'a' }]).includes("'=SUM"));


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
L.createItem(ps, { sku: 'PR-BC', name: 'Business card', category: 'print', kind: 'business card' }, ctx);
assert.ok(L.findProduct(ps, 'pr-bc'), 'new items are added to the product list');
assert.strictEqual(ps.items[0].kind, 'Business cards');
L.createItem(ps, { sku: 'Cloudflare Sticker', name: 'Cloudflare Sticker', category: 'print', kind: 'Stickers' }, ctx);
assert.strictEqual(ps.products.filter((p) => p.sku.toLowerCase() === 'cloudflare sticker').length, 1, 'no duplicate product');
const r2 = L.rowsFromCSV('Product Name,Product SKU,Size\nA name,A-SKU,small\n');
assert.deepStrictEqual(r2.rows, [{ name: 'A name', sku: 'A-SKU' }]);

// sample data is consistent
const demo = L.sampleState('demo');
assert.ok(L.stockLevels(demo).every((i) => i.on_hand >= 0));
console.log('All logic tests passed.', L.stockLevels(demo).filter((i) => i.out_at_events).map((i) => `${i.sku} out:${i.out_at_events}`).join(' '));
