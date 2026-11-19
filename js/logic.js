/*
 * Inventory "brain" — the rules that decide what is allowed and how stock is calculated.
 *
 * Core idea: stock is never typed in directly. Every change is a ledger entry and the stock
 * on hand is the sum of all entries for an item. Entry types:
 *   opening  — day-0 stock when an item is added
 *   inward   — material received (purchase order, return order, event return)
 *   ship     — material picked from the shelf to pack & ship an order (deducts)
 *   scrap    — outdated / damaged material written off (deducts, tracked separately)
 *   adjust   — correction after a physical count
 *   reversal — undo of a wrong entry (admins only)
 *
 * The same rules are enforced in the database (supabase/schema.sql) for the live version;
 * this file runs them in the browser for demo mode and for instant, friendly form checks.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.InvLogic = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const CATEGORIES = {
    prizes: 'Partner prizes',
    print: 'Print material',
    consumables: 'Consumables',
    event_supplies: 'Event supplies',
  };
  // Suggested kinds per category. Print material must use one of its kinds exactly.
  const KINDS = {
    prizes: ['Keyboards', 'IoT kits', 'Dev kits', 'Hardware wallets', 'Other prizes'],
    print: ['Stickers', 'Postcards', 'Flyers', 'Business cards', 'Other print'],
    consumables: ['Tapes', 'Cutters', 'Zipper bags', 'Other stationery'],
    event_supplies: ['Table cloths', 'Banners', 'Standees', 'Hardware lab'],
  };
  const STRICT_KIND_CATEGORIES = ['print'];
  const RETURNABLE_CATEGORY = 'event_supplies';

  const TYPES = {
    opening: 'Opening stock',
    inward: 'Inward',
    ship: 'Packed & shipped',
    scrap: 'Scrapped',
    adjust: 'Count adjustment',
    reversal: 'Reversal',
  };
  const BATCH_TYPES = ['inward', 'ship', 'scrap'];
  const INWARD_SOURCES = ['Purchase order', 'Return order', 'Event return', 'Other'];
  const REF_REQUIRED_SOURCES = ['Purchase order', 'Return order'];
  const EVENT_RETURN = 'Event return';
  const SCRAP_REASONS = ['Outdated', 'Damaged', 'Expired', 'Lost', 'Other'];
  const UNITS = ['pcs', 'box', 'pack', 'roll', 'ream', 'set', 'kg', 'm'];

  // ---------- users & permissions (mirrors public.role_perms in the database) ----------
  const PERMISSIONS = [
    ['ship', 'Packing & shipping'],
    ['inward', 'Inward'],
    ['add_products', 'Add products to the list'],
    ['scrap', 'Scrap'],
    ['adjust', 'Physical count adjustment'],
    ['manage_items', 'Add / edit / archive items, import'],
    ['manage_products', 'Remove products / upload product list'],
    ['reverse', 'Reverse entries'],
    ['manage_users', 'Manage users and permissions'],
  ];
  const ROLES = { admin: 'Admin', manager: 'Manager', staff: 'Staff', viewer: 'Viewer' };
  const ROLE_PERMS = {
    admin: PERMISSIONS.map((p) => p[0]),
    manager: ['ship', 'inward', 'add_products', 'scrap', 'adjust', 'manage_items'],
    staff: ['ship', 'inward', 'add_products'],
    viewer: [],
  };
  const samePerms = (a, b) => a.length === b.length && a.every((x) => b.includes(x));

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
    const v = clean(value).toLowerCase().replace(/[\s-]+/g, '_');
    if (!v) fail('Please choose a category.');
    if (CATEGORIES[v]) return v;
    const byLabel = Object.keys(CATEGORIES).find((k) => CATEGORIES[k].toLowerCase().replace(/[\s-]+/g, '_') === v);
    if (byLabel) return byLabel;
    const alias = {
      devices: 'prizes', device: 'prizes', prize: 'prizes', partner_prize: 'prizes',
      print_material: 'print', print_materials: 'print', printing: 'print',
      consumable: 'consumables', stationery: 'consumables', stationary: 'consumables',
      event_supply: 'event_supplies', event: 'event_supplies', events: 'event_supplies', returnables: 'event_supplies',
    }[v];
    if (alias) return alias;
    return fail(`Category must be one of: ${Object.values(CATEGORIES).join(', ')}.`);
  }

  function normalizeKind(category, value) {
    const v = clean(value);
    const list = KINDS[category] || [];
    if (!v) fail(`Kind is required (e.g. ${list.slice(0, 3).join(', ')}).`);
    const vl = v.toLowerCase();
    const match = list.find((k) => k.toLowerCase() === vl || k.toLowerCase() === vl + 's' || k.toLowerCase().replace(/s$/, '') === vl);
    if (match) return match;
    if (STRICT_KIND_CATEGORIES.includes(category)) fail(`Kind for ${CATEGORIES[category]} must be one of: ${list.join(', ')}.`);
    return v;
  }

  function normalizeItem(input) {
    const sku = clean(input.sku);
    const name = clean(input.name);
    if (!sku) fail('Item code (SKU) is required.');
    if (!name) fail('Item name is required.');
    const category = normalizeCategory(input.category);
    const kind = normalizeKind(category, input.kind);
    const reorder = clean(input.reorder_level) === '' ? 0 : wholeNumber(input.reorder_level, 'Reorder level');
    if (reorder < 0) fail('Reorder level cannot be negative.');
    return {
      sku,
      name,
      category,
      kind,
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

  // Rules for the shared details of an Inward / Packing & shipping / Scrap entry.
  function validateHeader(type, h) {
    const reason = orNull(h.reason);
    const reference = orNull(h.reference);
    if (type === 'inward') {
      if (!reason) fail('Please choose where the material is coming from.');
      if (!INWARD_SOURCES.includes(reason)) fail(`Unknown inward source "${reason}".`);
      if (REF_REQUIRED_SOURCES.includes(reason) && !reference) fail(`${reason} number is required.`);
    } else if (type === 'ship') {
      if (!reference) fail('Order number is required for packing & shipping.');
    } else if (type === 'scrap') {
      if (!reason) fail('Please choose why this material is being scrapped.');
    }
  }

  // ---------- state helpers ----------
  function emptyState() { return { items: [], movements: [], products: [], seq: 0 }; }

  function newId() {
    return (typeof crypto !== 'undefined' && crypto.randomUUID)
      ? crypto.randomUUID()
      : 'id-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
  }

  function defaultCtx(user, isAdmin) {
    return { user: user || 'demo', isAdmin: !!isAdmin, now: () => new Date().toISOString(), newId };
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

  // For event supplies: units shipped out minus units that came back (reversals count against their original).
  function outAtEventsByItem(state) {
    const byId = new Map(state.movements.map((m) => [m.id, m]));
    const out = new Map();
    for (const m of state.movements) {
      const eff = m.type === 'reversal' ? byId.get(m.reverses_id) : m;
      if (!eff) continue;
      let delta = 0;
      if (eff.type === 'ship') delta = -m.qty_change;
      else if (eff.type === 'inward' && eff.reason === EVENT_RETURN) delta = -m.qty_change;
      if (delta) out.set(m.item_id, (out.get(m.item_id) || 0) + delta);
    }
    return out;
  }

  function stockLevels(state) {
    const totals = new Map();
    const last = new Map();
    for (const m of state.movements) {
      totals.set(m.item_id, (totals.get(m.item_id) || 0) + m.qty_change);
      const prev = last.get(m.item_id);
      if (!prev || m.created_at > prev) last.set(m.item_id, m.created_at);
    }
    const away = outAtEventsByItem(state);
    return state.items.map((i) => {
      const onHand = totals.get(i.id) || 0;
      return {
        ...i,
        on_hand: onHand,
        out_at_events: i.category === RETURNABLE_CATEGORY ? Math.max(0, away.get(i.id) || 0) : 0,
        last_movement_at: last.get(i.id) || null,
        status: statusFor(onHand, i.reorder_level),
      };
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
    const party = orNull(input.party);
    const note = orNull(input.note);
    const balance = balanceOf(state, item.id);
    let change;

    switch (type) {
      case 'opening':
        if (state.movements.some((m) => m.item_id === item.id)) {
          fail(`Opening stock for "${item.name}" is already set. Use Inward or a count adjustment instead.`);
        }
        if (qty <= 0) fail('Opening quantity must be more than 0.');
        change = qty;
        break;
      case 'inward':
        validateHeader(type, input);
        if (reason === EVENT_RETURN && item.category !== RETURNABLE_CATEGORY) {
          fail(`"${item.name}" is not an event supply. Use Return order or Purchase order instead.`);
        }
        if (qty <= 0) fail('Quantity must be more than 0.');
        change = qty;
        break;
      case 'ship':
      case 'scrap':
        validateHeader(type, input);
        if (qty <= 0) fail('Quantity must be more than 0.');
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
      party,
      note,
      batch_id: input.batch_id || null,
      reverses_id: null,
      created_at: ctx.now(),
      created_by_email: ctx.user,
    };
    state.movements.push(movement);
    return movement;
  }

  // One Inward / Packing & shipping / Scrap entry with several items. All lines succeed or none do.
  function recordBatch(state, input, ctx) {
    const type = input.type;
    if (!BATCH_TYPES.includes(type)) fail(`Unknown entry type "${type}".`);
    validateHeader(type, input);
    const lines = (input.lines || []).filter((l) => l && (l.item_id || clean(l.quantity)));
    if (!lines.length) fail('Add at least one item.');
    const seen = new Set();
    lines.forEach((l, i) => {
      if (!l.item_id) fail(`Line ${i + 1}: please choose an item.`);
      if (seen.has(l.item_id)) fail(`Line ${i + 1}: this item is already in the list. Combine the quantities into one line.`);
      seen.add(l.item_id);
    });
    const draft = JSON.parse(JSON.stringify(state));
    const batchId = ctx.newId();
    const created = lines.map((l, i) => {
      try {
        return recordMovement(draft, { ...input, item_id: l.item_id, quantity: l.quantity, batch_id: batchId }, ctx);
      } catch (e) { return fail(`Line ${i + 1}: ${e.message}`); }
    });
    state.items = draft.items;
    state.movements = draft.movements;
    state.seq = draft.seq;
    return created;
  }

  function reverseMovement(state, movementId, note, ctx) {
    if (!ctx.isAdmin) fail('Only an admin can reverse entries.');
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
      party: orig.party || null,
      note: orNull(note),
      batch_id: null,
      reverses_id: orig.id,
      created_at: ctx.now(),
      created_by_email: ctx.user,
    };
    state.movements.push(movement);
    return movement;
  }

  // ---------- product catalogue (the master list of SKUs) ----------
  function normalizeProduct(input) {
    const sku = clean(input.sku).replace(/\s+/g, ' ');
    const name = clean(input.name).replace(/\s+/g, ' ') || sku;
    if (!sku) fail('Product SKU is required.');
    return { sku, name };
  }

  function findProduct(state, sku) {
    const k = clean(sku).toLowerCase();
    return (state.products || []).find((p) => p.sku.toLowerCase() === k) || null;
  }

  // Anyone can add a product to the list.
  function addProduct(state, input, ctx, source) {
    const d = normalizeProduct(input);
    if (findProduct(state, d.sku)) fail(`A product with SKU "${d.sku}" is already in the list.`);
    const product = { id: ctx.newId(), ...d, source: source || 'manual', created_at: ctx.now(), created_by_email: ctx.user };
    state.products = state.products || [];
    state.products.push(product);
    return product;
  }

  // Only admins can remove products. Items already in inventory are not affected.
  function removeProduct(state, id, ctx) {
    if (!ctx.isAdmin) fail('Only an admin can remove products.');
    const before = (state.products || []).length;
    state.products = (state.products || []).filter((p) => p.id !== id);
    if (state.products.length === before) fail('Product not found.');
  }

  // Admin bulk upload: adds new SKUs, skips ones already listed, never deletes.
  function importProducts(state, rows, ctx) {
    if (!ctx.isAdmin) fail('Only an admin can upload the product list.');
    let added = 0;
    for (const r of rows) {
      let d;
      try { d = normalizeProduct(r); } catch (e) { continue; }
      if (findProduct(state, d.sku)) continue;
      addProduct(state, d, ctx, 'csv');
      added++;
    }
    return added;
  }

  function createItem(state, input, ctx) {
    const data = normalizeItem(input);
    const opening = normalizeOpening(input.opening_qty);
    if (state.items.some((i) => i.sku.toLowerCase() === data.sku.toLowerCase())) {
      fail(`An item with code "${data.sku}" already exists.`);
    }
    const item = { id: ctx.newId(), ...data, is_active: true, created_at: ctx.now() };
    state.items.push(item);
    if (!findProduct(state, data.sku)) addProduct(state, { sku: data.sku, name: data.name }, ctx);
    const movement = opening > 0 ? recordMovement(state, { item_id: item.id, type: 'opening', quantity: opening }, ctx) : null;
    return { item, movement };
  }

  const EDITABLE = ['name', 'category', 'kind', 'model_number', 'unit', 'reorder_level', 'notes', 'is_active'];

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
    sku: ['sku', 'item_code', 'code', 'itemcode', 'product_sku'],
    name: ['name', 'item_name', 'item', 'product', 'product_name'],
    category: ['category', 'group'],
    kind: ['kind', 'sub_category', 'subcategory', 'sub-category', 'type', 'sub_type'],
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
    { sku: 'PZ-KB-K120', name: 'Mechanical keyboard', category: 'Partner prizes', kind: 'Keyboards', model_number: 'K120-US', unit: 'pcs', reorder_level: 10, opening_qty: 40, notes: '' },
    { sku: 'PR-STK-LOGO', name: 'MLH logo sticker', category: 'Print material', kind: 'Stickers', model_number: '', unit: 'pcs', reorder_level: 500, opening_qty: 5000, notes: '' },
    { sku: 'CS-TAPE-48', name: 'Packing tape 48mm', category: 'Consumables', kind: 'Tapes', model_number: '', unit: 'roll', reorder_level: 12, opening_qty: 60, notes: '' },
    { sku: 'EV-STANDEE-01', name: 'MLH roll-up standee', category: 'Event supplies', kind: 'Standees', model_number: '', unit: 'pcs', reorder_level: 2, opening_qty: 8, notes: '' },
  ], ['sku', 'name', 'category', 'kind', 'model_number', 'unit', 'reorder_level', 'opening_qty', 'notes'].map((k) => ({ label: k, value: k })));

  // ---------- sample data for demo ----------
  function sampleState(user) {
    const state = emptyState();
    let t = Date.now() - 6 * 86400000;
    const ctx = { ...defaultCtx(user, true), now: () => new Date((t += 3 * 3600000)).toISOString() };
    const items = [
      ['PZ-KB-K120', 'Mechanical keyboard', 'prizes', 'Keyboards', 'K120-US', 'pcs', 10, 42],
      ['PZ-IOT-KIT', 'IoT starter kit', 'prizes', 'IoT kits', 'IOT-SK-2', 'set', 5, 24],
      ['PZ-ESP32', 'ESP32 development kit', 'prizes', 'Dev kits', 'ESP32-DEVKITC', 'pcs', 15, 60],
      ['PZ-HWW-1', 'Hardware wallet', 'prizes', 'Hardware wallets', 'HW1-GRY', 'pcs', 10, 30],
      ['PR-STK-LOGO', 'MLH logo sticker', 'print', 'Stickers', null, 'pcs', 500, 5000],
      ['PR-PC-2026', 'Season 2026 postcard', 'print', 'Postcards', null, 'pcs', 200, 1500],
      ['PR-FLY-A5', 'Hackathon flyer A5', 'print', 'Flyers', null, 'pcs', 300, 2000],
      ['CS-TAPE-48', 'Packing tape 48mm', 'consumables', 'Tapes', null, 'roll', 12, 60],
      ['CS-CUTTER', 'Box cutter', 'consumables', 'Cutters', null, 'pcs', 4, 10],
      ['CS-ZIP-M', 'Zipper bag (medium)', 'consumables', 'Zipper bags', '20x25cm', 'pcs', 200, 1000],
      ['EV-TCLOTH', 'MLH table cloth', 'event_supplies', 'Table cloths', '6ft', 'pcs', 4, 12],
      ['EV-BANNER', 'MLH vinyl banner', 'event_supplies', 'Banners', '3x1m', 'pcs', 2, 6],
      ['EV-STANDEE', 'MLH roll-up standee', 'event_supplies', 'Standees', null, 'pcs', 2, 8],
      ['EV-HWLAB-1', 'Hardware lab kit', 'event_supplies', 'Hardware lab', 'Lab box A', 'set', 1, 3],
    ];
    const ids = {};
    for (const [sku, name, category, kind, model_number, unit, reorder_level, opening_qty] of items) {
      ids[sku] = createItem(state, { sku, name, category, kind, model_number, unit, reorder_level, opening_qty }, ctx).item.id;
    }
    const lines = (arr) => arr.map(([sku, quantity]) => ({ item_id: ids[sku], quantity }));
    recordBatch(state, { type: 'ship', reference: 'ORD-10421', party: 'HackIndia Delhi', lines: lines([['PR-STK-LOGO', 800], ['PR-FLY-A5', 300], ['CS-ZIP-M', 120], ['EV-TCLOTH', 4], ['EV-BANNER', 2], ['EV-STANDEE', 3]]) }, ctx);
    recordBatch(state, { type: 'ship', reference: 'ORD-10433', party: 'Partner: hardware sponsor', lines: lines([['PZ-HWW-1', 22], ['PZ-KB-K120', 5]]) }, ctx);
    recordBatch(state, { type: 'inward', reason: 'Purchase order', reference: 'PO-2231', party: 'Sticker Mule', lines: lines([['PR-STK-LOGO', 2000]]) }, ctx);
    recordBatch(state, { type: 'inward', reason: 'Event return', reference: 'ORD-10421', party: 'HackIndia Delhi', lines: lines([['EV-TCLOTH', 4], ['EV-BANNER', 1]]) }, ctx);
    recordBatch(state, { type: 'scrap', reason: 'Outdated', note: '2025 season design', lines: lines([['PR-PC-2026', 1350]]) }, ctx);
    recordBatch(state, { type: 'ship', reference: 'ORD-10440', party: 'Hack Mumbai', lines: lines([['PZ-ESP32', 12], ['PZ-IOT-KIT', 2], ['CS-TAPE-48', 4]]) }, ctx);
    recordMovement(state, { item_id: ids['CS-TAPE-48'], type: 'adjust', quantity: 54, note: 'Monthly count' }, ctx);
    for (const sku of ['Cloudflare Sticker', 'Cloudflare Postcard', 'Solana Unruggable Hardware Wallets', 'DigiKey Hardware Lab Box 1',
      'Sharpies (Multiple Colors)', 'MLH 6x9 Letter Envelope', 'GitHub Octocat Stickers', 'Hack Day Flyer', 'MLH Winner Pin', 'Blue Tablecloth']) {
      addProduct(state, { sku }, ctx, 'csv');
    }
    return state;
  }

  return {
    CATEGORIES, KINDS, STRICT_KIND_CATEGORIES, RETURNABLE_CATEGORY, TYPES, BATCH_TYPES,
    INWARD_SOURCES, REF_REQUIRED_SOURCES, EVENT_RETURN, SCRAP_REASONS, UNITS,
    InventoryError, wholeNumber, normalizeItem, normalizeOpening, normalizeCategory, normalizeKind, validateHeader,
    emptyState, defaultCtx, balanceOf, statusFor, stockLevels,
    recordMovement, recordBatch, reverseMovement, createItem, updateItem, importItems,
    normalizeProduct, findProduct, addProduct, removeProduct, importProducts,
    PERMISSIONS, ROLES, ROLE_PERMS, samePerms,
    parseCSV, rowsFromCSV, toCSV, CSV_TEMPLATE, sampleState,
  };
});
