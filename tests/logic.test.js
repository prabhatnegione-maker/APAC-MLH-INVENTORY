const L = require('../js/logic.js');
const assert = require('assert');
let t = 0; const ctx = { user: 'demo', now: () => new Date(Date.UTC(2026,0,1,0,0,t++)).toISOString(), newId: () => 'id' + (t++) };
const s = L.emptyState();
const throws = (fn, re) => assert.throws(fn, (e) => { assert.match(e.message, re); return true; });
const kb = L.createItem(s, { sku: 'KB-1', name: 'Keyboard', category: 'Devices', reorder_level: '5', opening_qty: '20' }, ctx).item;
throws(() => L.createItem(s, { sku: 'kb-1', name: 'x', category: 'devices' }, ctx), /already exists/);
throws(() => L.createItem(s, { sku: 'Z', name: 'x', category: 'furniture' }, ctx), /Category must be/);
throws(() => L.createItem(s, { sku: 'Z', name: 'x', category: 'print', opening_qty: '2.5' }, ctx), /whole number/);
L.recordMovement(s, { item_id: kb.id, type: 'out', quantity: 5, reason: 'Customer order', reference: 'ORD-1' }, ctx);
throws(() => L.recordMovement(s, { item_id: kb.id, type: 'out', quantity: 5, reason: 'Customer order' }, ctx), /Order number is required/);
throws(() => L.recordMovement(s, { item_id: kb.id, type: 'out', quantity: 100, reason: 'Internal use' }, ctx), /Not enough stock for "Keyboard": 15 pcs available, 100 requested/);
throws(() => L.recordMovement(s, { item_id: kb.id, type: 'out', quantity: 3 }, ctx), /reason/);
throws(() => L.recordMovement(s, { item_id: kb.id, type: 'opening', quantity: 3 }, ctx), /already set/);
const pin = L.recordMovement(s, { item_id: kb.id, type: 'in', quantity: 10, reason: 'New delivery / purchase', reference: 'PO-9' }, ctx);
const adj = L.recordMovement(s, { item_id: kb.id, type: 'adjust', quantity: 22 }, ctx);
assert.deepStrictEqual([adj.qty_change, adj.balance_after, adj.reason], [-3, 22, 'Physical count']);
throws(() => L.recordMovement(s, { item_id: kb.id, type: 'adjust', quantity: 22 }, ctx), /Nothing to adjust/);
const rev = L.reverseMovement(s, pin.id, 'typo', ctx);
assert.deepStrictEqual([rev.qty_change, rev.balance_after], [-10, 12]);
throws(() => L.reverseMovement(s, pin.id, '', ctx), /already been reversed/);
throws(() => L.reverseMovement(s, rev.id, '', ctx), /cannot itself/);
L.updateItem(s, kb.id, { reorder_level: 30 });
assert.strictEqual(L.stockLevels(s)[0].status, 'low');
assert.strictEqual(L.stockLevels(s)[0].on_hand, 12);
const before = JSON.stringify(s);
throws(() => L.importItems(s, [{ sku: 'A', name: 'A', category: 'consumables', opening_qty: '5' }, { sku: 'B', name: '', category: 'print' }], ctx), /Row 2: Item name is required/);
assert.strictEqual(JSON.stringify(s), before, 'failed import must not change state');
assert.strictEqual(L.importItems(s, [{ sku: 'A', name: 'Tape', category: 'Consumables', opening_qty: '5' }, { sku: 'B', name: 'Labels', category: 'print material' }], ctx), 2);
// ledger invariant: balance_after matches running sum
const run = {}; for (const m of s.movements) { run[m.item_id] = (run[m.item_id] || 0) + m.qty_change; assert.strictEqual(run[m.item_id], m.balance_after); }
// CSV
const { rows, unknownHeaders } = L.rowsFromCSV('Item Code,Item Name,Category,Model No,Qty,Colour\r\n"X-1","Box, small",consumables,,"10",red\n\n');
assert.deepStrictEqual(rows, [{ sku: 'X-1', name: 'Box, small', category: 'consumables', model_number: '', opening_qty: '10' }]);
assert.deepStrictEqual(unknownHeaders, ['Colour']);
assert.ok(L.toCSV([{ a: '=SUM(A1)' }], [{ label: 'a', value: 'a' }]).includes("'=SUM"));
assert.strictEqual(L.rowsFromCSV(L.CSV_TEMPLATE).rows.length, 3);
// sample data is internally consistent
const demo = L.sampleState('demo'); assert.ok(L.stockLevels(demo).every((i) => i.on_hand >= 0));
console.log('All logic tests passed. Sample statuses:', L.stockLevels(demo).map(i => i.sku + ':' + i.on_hand + ':' + i.status).join(' '));
