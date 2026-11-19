/*
 * Inventory "brain" — the rules that decide what is allowed and how stock is calculated.
 *
 * Core idea: stock is never typed in directly. Every change is a ledger entry
 * (opening, in, out, adjust, reversal) and the stock on hand is the sum of all entries.
 * The same rules are enforced in the database (supabase/schema.sql) for the live version;
 * this file runs them in the browser for demo mode and for friendly validation messages.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.InvLogic = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const CATEGORIES = { devices: 'Devices', print: 'Print material', consumables: 'Consumables' };
  const TYPES = {
    opening: 'Opening stock',
    in: 'Stock in',
    out: 'Stock out',
    adjust: 'Count adjustment',
    reversal: 'Reversal',
  };
  const OUT_REASONS = ['Customer order', 'Internal use', 'Replacement / warranty', 'Sample / demo', 'Damaged / scrapped', 'Other'];
  const IN_REASONS = ['New delivery / purchase', 'Customer return', 'Transfer in', 'Other'];
  const ORDER_REQUIRED_REASON = 'Customer order';
  const UNITS = ['pcs', 'box', 'pack', 'roll', 'ream', 'set', 'kg', 'm'];

  class InventoryError extends Error {
    constructor(message) { super(message); this.name = 'InventoryError'; }
  }
  const fail = (message) => { throw new InventoryError(message); };

  const clean = (v) => (v == null ? '' : String(v).trim());
  const orNull = (v) => clean(v) || null;

  function wholeNumber(value, label) {
    const s = clean(value);
    if (s === '') fail(`${label} is required.`);
    const n = Number(s);
    if (!Number.isInteger(n)) fail(`${label} must be a whole number.`);
    return n;
  }

  function normalizeCategory(value) {
    const v = clean(value).toLowerCase();
    if (CATEGORIES[v]) return v;
    const byLabel = Object.keys(CATEGORIES).find((k) => CATEGORIES[k].toLowerCase() === v);
    if (byLabel) return byLabel;
    if (v === 'device') return 'devices';
    if (v === 'consumable') return 'consumables';
    if (v === 'print materials' || v === 'printing') return 'print';
    return fail(`Category must be one of: ${Object.values(CATEGORIES).join(', ')}.`);
  }

  function normalizeItem(input) {
    const sku = clean(input.sku);
    const name = clean(input.name);
    if (!sku) fail('Item code (SKU) is required.');
    if (!name) fail('Item name is required.');
    const category = normalizeCategory(input.category);
    const reorder = clean(input.reorder_level) === '' ? 0 : wholeNumber(input.reorder_level, 'Reorder level');
    if (reorder < 0) fail('Reorder level cannot be negative.');
    return {
      sku,
      name,
      category,
      model_number: orNull(input.model_number),
      unit: clean(input.unit) || 'pcs',
      reorder_level: reorder,
      notes: orNull(input.notes),
    };
  }

  function normalizeOpening(value) {
    const n = clean(value) === '' ? 0 : wholeNumber(value, 'Opening quantity');
    if (n < 0) fail('Opening quantity cannot be negative.');
    return n;
  }

  // ---------- state helpers ----------
  function emptyState() { return { items: [], movements: [], seq: 0 }; }

  function defaultCtx(user) {
    return {
      user: user || 'demo',
      now: () => new Date().toISOString(),
      newId: () => (typeof crypto !== 'undefined' && crypto.randomUUID)
        ? crypto.randomUUID()
        : 'id-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 10),
    };
  }

  function balanceOf(state, itemId) {
    let b = 0;
    for (const m of state.movements) if (m.item_id === itemId) b += m.qty_change;
    return b;
  }

  function statusFor(onHand, reorderLevel) {
    if (onHand <= 0) return 'out';
    if (onHand <= reorderLevel) return 'low';
    return 'ok';
  }

  function stockLevels(state) {
    const totals = new Map();
    const last = new Map();
    for (const m of state.movements) {
      totals.set(m.item_id, (totals.get(m.item_id) || 0) + m.qty_change);
      const prev = last.get(m.item_id);
      if (!prev || m.created_at > prev) last.set(m.item_id, m.created_at);
    }
    return state.items.map((i) => {
      const onHand = totals.get(i.id) || 0;
      return { ...i, on_hand: onHand, last_movement_at: last.get(i.id) || null, status: statusFor(onHand, i.reorder_level) };
    });
  }

  // ---------- actions (validate fully, then mutate) ----------
  function recordMovement(state, input, ctx) {
    const item = state.items.find((i) => i.id === input.item_id);
    if (!item) fail('Please choose an item.');
    if (!item.is_active) fail(`"${item.name}" is archived. Restore it before recording stock.`);
    const type = input.type;
    const qty = wholeNumber(input.quantity, type === 'adjust' ? 'Counted quantity' : 'Quantity');
    let reason = orNull(input.reason);
    const reference = orNull(input.reference);
    const note = orNull(input.note);
    const balance = balanceOf(state, item.id);
    let change;

    switch (type) {
      case 'opening':
        if (state.movements.some((m) => m.item_id === item.id)) {
          fail(`Opening stock for "${item.name}" is already set. Use Stock In or a count adjustment instead.`);
        }
        if (qty <= 0) fail('Opening quantity must be more than 0.');
        change = qty;
        break;
      case 'in':
        if (qty <= 0) fail('Quantity must be more than 0.');
        change = qty;
        break;
      case 'out':
        if (qty <= 0) fail('Quantity must be more than 0.');
        if (!reason) fail('Please choose a reason for this stock out.');
        if (reason === ORDER_REQUIRED_REASON && !reference) fail('Order number is required for customer orders.');
        if (qty > balance) fail(`Not enough stock for "${item.name}": ${balance} ${item.unit} available, ${qty} requested.`);
        change = -qty;
        break;
      case 'adjust':
        if (qty < 0) fail('Counted quantity cannot be negative.');
        change = qty - balance;
        if (change === 0) fail(`Counted quantity matches the system stock (${balance}). Nothing to adjust.`);
        reason = reason || 'Physical count';
        break;
      default:
        fail(`Unknown entry type "${type}".`);
    }

    const movement = {
      id: ++state.seq,
      item_id: item.id,
      type,
      qty_change: change,
      balance_after: balance + change,
      reason,
      reference,
      note,
      reverses_id: null,
      created_at: ctx.now(),
      created_by_email: ctx.user,
    };
    state.movements.push(movement);
    return movement;
  }

  function reverseMovement(state, movementId, note, ctx) {
    const orig = state.movements.find((m) => m.id === Number(movementId));
    if (!orig) fail('Entry not found.');
    if (orig.type === 'reversal') fail('A reversal cannot itself be reversed.');
    if (state.movements.some((m) => m.reverses_id === orig.id)) fail('This entry has already been reversed.');
    const item = state.items.find((i) => i.id === orig.item_id);
    const balance = balanceOf(state, orig.item_id);
    const after = balance - orig.qty_change;
    if (after < 0) fail(`Cannot reverse: "${item.name}" would go below zero (${balance} ${item.unit} in stock).`);
    const movement = {
      id: ++state.seq,
      item_id: orig.item_id,
      type: 'reversal',
      qty_change: -orig.qty_change,
      balance_after: after,
      reason: `Reversal of entry #${orig.id}`,
      reference: orig.reference,
      note: orNull(note),
      reverses_id: orig.id,
      created_at: ctx.now(),
      created_by_email: ctx.user,
    };
    state.movements.push(movement);
    return movement;
  }

  function createItem(state, input, ctx) {
    const data = normalizeItem(input);
    const opening = normalizeOpening(input.opening_qty);
    if (state.items.some((i) => i.sku.toLowerCase() === data.sku.toLowerCase())) {
      fail(`An item with code "${data.sku}" already exists.`);
    }
    const item = { id: ctx.newId(), ...data, is_active: true, created_at: ctx.now() };
    state.items.push(item);
    const movement = opening > 0 ? recordMovement(state, { item_id: item.id, type: 'opening', quantity: opening }, ctx) : null;
    return { item, movement };
  }

  const EDITABLE = ['name', 'category', 'model_number', 'unit', 'reorder_level', 'notes', 'is_active'];

  function updateItem(state, id, patch) {
    const item = state.items.find((i) => i.id === id);
    if (!item) fail('Item not found.');
    const merged = { ...item };
    for (const k of EDITABLE) if (k in patch) merged[k] = patch[k];
    const data = normalizeItem(merged);
    Object.assign(item, data, { is_active: merged.is_active !== false });
    return item;
  }

  // All-or-nothing: if any row fails, nothing is imported.
  function importItems(state, rows, ctx) {
    if (!rows.length) fail('The file has no item rows.');
    const draft = JSON.parse(JSON.stringify(state));
    rows.forEach((row, idx) => {
      try { createItem(draft, row, ctx); } catch (e) { fail(`Row ${idx + 1}: ${e.message}`); }
    });
    state.items = draft.items;
    state.movements = draft.movements;
    state.seq = draft.seq;
    return rows.length;
  }

  // ---------- CSV ----------
  function parseCSV(text) {
    const rows = [];
    let row = [], field = '', inQuotes = false;
    const s = String(text).replace(/^﻿/, '');
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (inQuotes) {
        if (c === '"') {
          if (s[i + 1] === '"') { field += '"'; i++; } else inQuotes = false;
        } else field += c;
      } else if (c === '"') inQuotes = true;
      else if (c === ',') { row.push(field); field = ''; }
      else if (c === '\n' || c === '\r') {
        if (c === '\r' && s[i + 1] === '\n') i++;
        row.push(field); rows.push(row); row = []; field = '';
      } else field += c;
    }
    if (field !== '' || row.length) { row.push(field); rows.push(row); }
    return rows.filter((r) => r.some((v) => v.trim() !== ''));
  }

  const HEADER_ALIASES = {
    sku: ['sku', 'item_code', 'code', 'itemcode'],
    name: ['name', 'item_name', 'item', 'product', 'product_name'],
    category: ['category', 'type', 'group'],
    model_number: ['model_number', 'model', 'model_no', 'modelno', 'model_#'],
    unit: ['unit', 'uom', 'units'],
    reorder_level: ['reorder_level', 'reorder', 'min_stock', 'minimum', 'reorder_at'],
    opening_qty: ['opening_qty', 'opening', 'opening_stock', 'opening_quantity', 'qty', 'quantity', 'stock'],
    notes: ['notes', 'note', 'description', 'remarks'],
  };

  function rowsFromCSV(text) {
    const table = parseCSV(text);
    if (!table.length) return { rows: [], unknownHeaders: [] };
    const headers = table[0].map((h) => h.trim().toLowerCase().replace(/[\s.]+/g, '_'));
    const map = headers.map((h) => Object.keys(HEADER_ALIASES).find((k) => HEADER_ALIASES[k].includes(h)) || null);
    const unknownHeaders = table[0].filter((h, i) => !map[i] && h.trim());
    const rows = table.slice(1).map((r) => {
      const o = {};
      map.forEach((key, i) => { if (key) o[key] = (r[i] || '').trim(); });
      return o;
    });
    return { rows, unknownHeaders };
  }

  function toCSV(rows, columns) {
    const esc = (v) => {
      if (v == null) return '';
      let s = String(v);
      if (typeof v === 'string' && /^[=+\-@]/.test(s)) s = "'" + s; // stop spreadsheet formula injection
      return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
    };
    const lines = [columns.map((c) => esc(c.label)).join(',')];
    for (const r of rows) lines.push(columns.map((c) => esc(typeof c.value === 'function' ? c.value(r) : r[c.value])).join(','));
    return lines.join('\r\n');
  }

  const CSV_TEMPLATE = toCSV([
    { sku: 'KB-K120', name: 'Mechanical keyboard', category: 'Devices', model_number: 'K120-US', unit: 'pcs', reorder_level: 10, opening_qty: 40, notes: '' },
    { sku: 'PR-BROCH-A4', name: 'A4 product brochure', category: 'Print material', model_number: '', unit: 'pcs', reorder_level: 200, opening_qty: 1500, notes: '2025 edition' },
    { sku: 'CS-TAPE-48', name: 'Packing tape 48mm', category: 'Consumables', model_number: '', unit: 'roll', reorder_level: 12, opening_qty: 60, notes: '' },
  ], ['sku', 'name', 'category', 'model_number', 'unit', 'reorder_level', 'opening_qty', 'notes'].map((k) => ({ label: k, value: k })));

  // ---------- sample data for demo ----------
  function sampleState(user) {
    const state = emptyState();
    const base = Date.now() - 6 * 86400000;
    let t = base;
    const ctx = { ...defaultCtx(user), now: () => new Date((t += 3 * 3600000)).toISOString() };
    const items = [
      ['KB-K120', 'Mechanical keyboard', 'devices', 'K120-US', 'pcs', 10, 42],
      ['KB-K380', 'Wireless keyboard', 'devices', 'K380-BLK', 'pcs', 8, 15],
      ['IOT-START', 'IoT starter kit', 'devices', 'IOT-SK-2', 'set', 5, 24],
      ['DEV-ESP32', 'ESP32 development kit', 'devices', 'ESP32-DEVKITC', 'pcs', 15, 60],
      ['HW-WALLET1', 'Hardware wallet', 'devices', 'HW1-GRY', 'pcs', 10, 30],
      ['PR-BROCH-A4', 'A4 product brochure', 'print', null, 'pcs', 200, 1500],
      ['PR-LABEL', 'Product label roll', 'print', 'LBL-50x25', 'roll', 5, 12],
      ['PR-MANUAL', 'Quick start manual', 'print', 'QSG-v3', 'pcs', 100, 400],
      ['CS-BOX-S', 'Shipping box (small)', 'consumables', '20x15x10', 'pcs', 50, 300],
      ['CS-TAPE-48', 'Packing tape 48mm', 'consumables', null, 'roll', 12, 60],
      ['CS-BUBBLE', 'Bubble wrap roll', 'consumables', '1m x 50m', 'roll', 3, 6],
    ];
    const ids = {};
    for (const [sku, name, category, model_number, unit, reorder_level, opening_qty] of items) {
      ids[sku] = createItem(state, { sku, name, category, model_number, unit, reorder_level, opening_qty }, ctx).item.id;
    }
    const out = (sku, q, reason, reference) => recordMovement(state, { item_id: ids[sku], type: 'out', quantity: q, reason, reference }, ctx);
    const inn = (sku, q, reason, reference) => recordMovement(state, { item_id: ids[sku], type: 'in', quantity: q, reason, reference }, ctx);
    out('KB-K120', 5, 'Customer order', 'ORD-10421');
    out('HW-WALLET1', 22, 'Customer order', 'ORD-10422');
    out('CS-BOX-S', 40, 'Customer order', 'ORD-10422');
    out('PR-BROCH-A4', 1350, 'Internal use', 'Trade show');
    inn('DEV-ESP32', 25, 'New delivery / purchase', 'PO-2231');
    out('DEV-ESP32', 12, 'Customer order', 'ORD-10430');
    out('CS-BUBBLE', 4, 'Internal use', null);
    out('KB-K380', 15, 'Customer order', 'ORD-10433');
    out('IOT-START', 2, 'Sample / demo', 'Client visit');
    recordMovement(state, { item_id: ids['CS-TAPE-48'], type: 'adjust', quantity: 54, note: 'Monthly count' }, ctx);
    return state;
  }

  return {
    CATEGORIES, TYPES, OUT_REASONS, IN_REASONS, ORDER_REQUIRED_REASON, UNITS,
    InventoryError, wholeNumber, normalizeItem, normalizeOpening, normalizeCategory,
    emptyState, defaultCtx, balanceOf, statusFor, stockLevels,
    recordMovement, reverseMovement, createItem, updateItem, importItems,
    parseCSV, rowsFromCSV, toCSV, CSV_TEMPLATE, sampleState,
  };
});
