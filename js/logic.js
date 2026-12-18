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

  // One field groups items: the category. (Until 2026-11-25 items also had a "kind"; it was dropped
  // because nothing depended on it. Old values are kept in the database but not used.)
  const CATEGORIES = {
    prizes: 'Partner prizes',
    print: 'Print material',
    swag: 'Partner swag',
    consumables: 'Other consumables',
    event_supplies: 'Event supplies',
  };
  // What goes where (shown as help in the item form).
  const CATEGORY_HINTS = {
    prizes: 'Prizes from partners: keyboards, dev kits, hardware wallets, gadgets…',
    print: 'MLH printed material: stickers, postcards, flyers, business cards…',
    swag: 'Partner swag and partner stickers: t-shirts, hoodies, bottles, bags…',
    consumables: 'Everything else that gets used up: tape, cutters, zipper bags, scrunchies…',
    event_supplies: 'Comes back after events: table cloths, banners, standees, hardware lab…',
  };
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
    ['add_items', 'Add items, import items'],
    ['edit_items', 'Edit item details (code, name, category…) and photos'],
    ['archive_items', 'Archive / restore items'],
    ['manage_products', 'Remove products / upload product list'],
    ['reverse', 'Reverse entries'],
    ['manage_users', 'Manage users and permissions'],
  ];
  const ROLES = { admin: 'Admin', manager: 'Manager', staff: 'Staff', viewer: 'Viewer' };
  const ROLE_PERMS = {
    admin: PERMISSIONS.map((p) => p[0]),
    manager: ['ship', 'inward', 'add_products', 'scrap', 'adjust', 'add_items', 'edit_items', 'archive_items'],
    staff: ['ship', 'inward', 'add_products'],
    viewer: [],
  };
  const samePerms = (a, b) => a.length === b.length && a.every((x) => b.includes(x));
  // Before 2026-11-25 one permission ("manage_items") covered adding, editing and archiving items.
  const upgradePerms = (perms) => {
    const p = (perms || []).filter((x) => x !== 'manage_items');
    if ((perms || []).includes('manage_items')) ['add_items', 'edit_items', 'archive_items'].forEach((x) => { if (!p.includes(x)) p.push(x); });
    return p;
  };
  // Admins can always do everything.
  const effectivePerms = (role, perms) => (role === 'admin' ? ROLE_PERMS.admin.slice() : upgradePerms(perms));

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
      partner_swag: 'swag', merch: 'swag', merchandise: 'swag', partner_sticker: 'swag', partner_stickers: 'swag',
      consumable: 'consumables', other_consumable: 'consumables', stationery: 'consumables', stationary: 'consumables',
      event_supply: 'event_supplies', event: 'event_supplies', events: 'event_supplies', returnables: 'event_supplies',
    }[v];
    if (alias) return alias;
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
  function emptyState() { return { items: [], movements: [], products: [], orders: [], order_lines: [], sku_matches: [], seq: 0, lineSeq: 0 }; }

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
    let reference = orNull(input.reference);
    const order = input.order_id ? orderForShipping(state, type, input.order_id) : null;
    if (order) reference = order.order_number;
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
        validateHeader(type, { ...input, reference });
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
      order_id: order ? order.id : null,
      reverses_id: null,
      created_at: ctx.now(),
      created_by_email: ctx.user,
    };
    state.movements.push(movement);
    return movement;
  }

  function orderForShipping(state, type, orderId) {
    const o = (state.orders || []).find((x) => x.id === orderId);
    if (type !== 'ship') fail('Only packing & shipping entries can be linked to an order.');
    if (!o) fail('Order not found.');
    if (o.status === 'cancelled') fail(`Order ${o.order_number} is cancelled. Reopen it before packing against it.`);
    return o;
  }

  // One Inward / Packing & shipping / Scrap entry with several items. All lines succeed or none do.
  function recordBatch(state, input, ctx) {
    const type = input.type;
    if (!BATCH_TYPES.includes(type)) fail(`Unknown entry type "${type}".`);
    if (input.order_id) input = { ...input, reference: orderForShipping(state, type, input.order_id).order_number };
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
      order_id: orig.order_id || null,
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

  const EDITABLE = ['sku', 'name', 'category', 'model_number', 'unit', 'reorder_level', 'notes'];

  // Mirrors update_item in the database: every detail can change, including the code (SKU).
  // History stays with the item; the product list and order SKU matches follow a new code.
  function updateItem(state, id, patch, ctx) {
    const item = state.items.find((i) => i.id === id);
    if (!item) fail('Item not found.');
    const merged = { ...item };
    for (const k of EDITABLE) if (k in patch) merged[k] = patch[k];
    const data = normalizeItem(merged);
    const lc = (v) => String(v || '').toLowerCase();
    const oldSku = item.sku;
    if (state.items.some((i) => i.id !== id && lc(i.sku) === lc(data.sku))) fail(`Another item already uses the code "${data.sku}".`);
    Object.assign(item, data);
    if (data.sku !== oldSku) {
      const taken = (state.products || []).some((p) => lc(p.sku) === lc(data.sku) && lc(p.sku) !== lc(oldSku));
      if (!taken) {
        const old = (state.products || []).find((p) => lc(p.sku) === lc(oldSku));
        if (old) old.sku = data.sku; else addProduct(state, { sku: data.sku, name: data.name }, ctx || defaultCtx());
      }
      if (lc(data.sku) !== lc(oldSku)) {
        state.sku_matches = state.sku_matches || [];
        state.sku_matches.forEach((m) => { if (lc(m.our_sku) === lc(oldSku)) m.our_sku = data.sku; });
        if ((state.order_lines || []).some((l) => lc(l.sku) === lc(oldSku)) && !state.sku_matches.some((m) => lc(m.external_sku) === lc(oldSku))) {
          state.sku_matches.push({ external_sku: oldSku, our_sku: data.sku, created_at: (ctx || defaultCtx()).now(), created_by_email: (ctx || defaultCtx()).user });
        }
      }
    }
    return item;
  }

  function setItemActive(state, id, active) {
    const item = state.items.find((i) => i.id === id);
    if (!item) fail('Item not found.');
    item.is_active = active !== false;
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
      if (typeof v === 'string' && /^[=+\-@\t\r]/.test(s)) s = "'" + s; // stop spreadsheet formula injection (incl. leading tab / CR)
      return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
    };
    const lines = [columns.map((c) => esc(c.label)).join(',')];
    for (const r of rows) lines.push(columns.map((c) => esc(typeof c.value === 'function' ? c.value(r) : r[c.value])).join(','));
    return lines.join('\r\n');
  }

  const CSV_TEMPLATE = toCSV([
    { sku: 'PZ-KB-K120', name: 'Mechanical keyboard', category: 'Partner prizes', model_number: 'K120-US', unit: 'pcs', reorder_level: 10, opening_qty: 40, notes: '' },
    { sku: 'PR-STK-LOGO', name: 'MLH logo sticker', category: 'Print material', model_number: '', unit: 'pcs', reorder_level: 500, opening_qty: 5000, notes: '' },
    { sku: 'SW-TEE-M', name: 'Partner t-shirt (M)', category: 'Partner swag', model_number: '', unit: 'pcs', reorder_level: 20, opening_qty: 100, notes: '' },
    { sku: 'CS-TAPE-48', name: 'Packing tape 48mm', category: 'Other consumables', model_number: '', unit: 'roll', reorder_level: 12, opening_qty: 60, notes: '' },
    { sku: 'EV-STANDEE-01', name: 'MLH roll-up standee', category: 'Event supplies', model_number: '', unit: 'pcs', reorder_level: 2, opening_qty: 8, notes: '' },
  ], ['sku', 'name', 'category', 'model_number', 'unit', 'reorder_level', 'opening_qty', 'notes'].map((k) => ({ label: k, value: k })));

  // ---------- orders (imported from ShipStation) ----------
  // Same rules as the database functions import_orders / match_sku / set_order_status / delete_order.
  function ensureOrders(state) {
    if (!state.orders) state.orders = [];
    if (!state.order_lines) state.order_lines = [];
    if (!state.sku_matches) state.sku_matches = [];
    if (!state.order_addresses) state.order_addresses = [];
    if (!state.lineSeq) state.lineSeq = state.order_lines.reduce((m, l) => Math.max(m, l.id), 0);
    return state;
  }
  const lc = (v) => String(v || '').toLowerCase();
  const tidy = (v) => clean(v).replace(/\s+/g, ' ');

  function validDate(iso) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
    if (!m) return false;
    const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
    return d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3];
  }

  function importOrders(state, rows, ctx) {
    ensureOrders(state);
    if (!Array.isArray(rows) || !rows.length) fail('The file has no order lines to import.');
    const src = rows.map((r, i) => {
      const idx = i + 1;
      const num = clean(r.order_number);
      if (!num) fail(`Row ${idx}: the order number is missing.`);
      const sku = tidy(r.sku);
      if (!sku) fail(`Row ${idx} (order ${num}): the SKU is missing.`);
      const qs = clean(r.quantity);
      if (!/^[+-]?\d+$/.test(qs)) fail(`Row ${idx} (order ${num}): quantity must be a whole number.`);
      const qty = parseInt(qs, 10);
      if (qty <= 0) fail(`Row ${idx} (order ${num}): quantity must be more than 0.`);
      const date = clean(r.order_date);
      if (date && !validDate(date)) fail(`Row ${idx} (order ${num}): "${date}" is not a valid date.`);
      const ship = {};
      for (const k of SHIP_KEYS) { const v = tidy(r[k]); if (v) ship[k] = v; }
      return { idx, num, date: date || null, event: orNull(r.event), country: orNull(r.country), sku, name: tidy(r.name) || null, qty, ship };
    });
    const groups = new Map();
    for (const r of src) {
      if (!groups.has(lc(r.num))) groups.set(lc(r.num), []);
      groups.get(lc(r.num)).push(r);
    }
    let added = 0, lines = 0;
    let addresses = 0;
    for (const [key, list] of groups) {
      const first = (f) => (list.find((r) => r[f]) || {})[f] || null;
      const dates = list.map((r) => r.date).filter(Boolean).sort();
      // Ship-to details: the latest export wins, for new and existing orders.
      const ship = {};
      for (const k of SHIP_KEYS) { const hit = list.find((r) => r.ship[k]); ship[k] = hit ? hit.ship[k] : null; }
      const existing = state.orders.find((o) => lc(o.order_number) === key);
      const target = existing || null;
      if (target) {
        if (!target.event && first('event')) target.event = first('event');
        if (!target.order_date && dates[0]) target.order_date = dates[0];
        if (!target.country && first('country')) target.country = first('country');
        if (SHIP_KEYS.some((k) => ship[k])) { setAddress(state, target.id, ship); addresses++; }
        continue;
      }
      const order = {
        id: ctx.newId(), order_number: list[0].num, order_date: dates[0] || null, event: first('event'), country: first('country'),
        status: 'open', source: 'csv', created_at: ctx.now(), created_by_email: ctx.user, updated_at: null, updated_by_email: null,
      };
      state.orders.push(order); added++;
      if (SHIP_KEYS.some((k) => ship[k])) { setAddress(state, order.id, ship); addresses++; }
      const bySku = new Map();
      for (const r of list) {
        if (!bySku.has(lc(r.sku))) bySku.set(lc(r.sku), { sku: r.sku, name: null, quantity: 0 });
        const l = bySku.get(lc(r.sku));
        l.quantity += r.qty; if (!l.name && r.name) l.name = r.name;
      }
      let n = 0;
      for (const l of bySku.values()) {
        state.order_lines.push({ id: ++state.lineSeq, order_id: order.id, line_no: ++n, sku: l.sku, name: l.name, quantity: l.quantity });
        lines++;
      }
    }
    return { added, skipped: groups.size - added, lines, addresses };
  }

  // Ship-to fields kept for writing package labels (like the order_addresses table).
  const SHIP_KEYS = ['ship_name', 'address1', 'address2', 'address3', 'city', 'state', 'postal_code', 'phone'];
  function setAddress(state, orderId, ship) {
    state.order_addresses = state.order_addresses.filter((a) => a.order_id !== orderId);
    state.order_addresses.push({
      order_id: orderId, name: ship.ship_name || null, address1: ship.address1 || null, address2: ship.address2 || null,
      address3: ship.address3 || null, city: ship.city || null, state: ship.state || null, postal_code: ship.postal_code || null,
      phone: ship.phone || null, updated_at: new Date().toISOString(),
    });
  }
  function orderAddress(state, orderId) {
    ensureOrders(state);
    return state.order_addresses.find((a) => a.order_id === orderId) || null;
  }
  // The address as lines for a package label: name, company/event, street, city line, country, phone.
  function labelLines(addr, order) {
    if (!addr) return [];
    const cityLine = [addr.city, [addr.state, addr.postal_code].filter(Boolean).join(' ')].filter(Boolean).join(', ');
    return [addr.name, order && order.event, addr.address1, addr.address2, addr.address3, cityLine,
      order && order.country, addr.phone ? `Phone: ${addr.phone}` : null].filter(Boolean);
  }

  function matchSku(state, externalSku, ourSku, ctx) {
    ensureOrders(state);
    const ext = clean(externalSku);
    let our = clean(ourSku);
    if (!ext) fail('The ShipStation SKU is missing.');
    state.sku_matches = state.sku_matches.filter((m) => lc(m.external_sku) !== lc(ext));
    if (!our || lc(our) === lc(ext)) return;
    const hit = state.items.find((i) => lc(i.sku) === lc(our)) || (state.products || []).find((p) => lc(p.sku) === lc(our));
    if (!hit) fail(`"${our}" is not in the product list.`);
    our = hit.sku;
    state.sku_matches.push({ external_sku: ext, our_sku: our, created_at: ctx.now(), created_by_email: ctx.user });
  }

  function setOrderStatus(state, orderId, status, ctx) {
    ensureOrders(state);
    if (!['open', 'cancelled'].includes(status)) fail(`Unknown order status "${status}".`);
    const o = state.orders.find((x) => x.id === orderId);
    if (!o) fail('Order not found.');
    Object.assign(o, { status, updated_at: ctx.now(), updated_by_email: ctx.user });
    return o;
  }

  function deleteOrder(state, orderId, ctx) {
    ensureOrders(state);
    if (!ctx.isAdmin) fail('Only an admin can delete orders.');
    if (state.movements.some((m) => m.order_id === orderId)) {
      fail("Stock has already been packed for this order, so it can't be deleted. Cancel it instead.");
    }
    if (!state.orders.some((o) => o.id === orderId)) fail('Order not found.');
    state.orders = state.orders.filter((o) => o.id !== orderId);
    state.order_lines = state.order_lines.filter((l) => l.order_id !== orderId);
    state.order_addresses = state.order_addresses.filter((a) => a.order_id !== orderId);
  }

  // Order lines matched to our items / product list, with how much was packed (like the order_line_status view).
  function orderLineStatus(state, orderId) {
    ensureOrders(state);
    return state.order_lines.filter((l) => !orderId || l.order_id === orderId)
      .sort((a, b) => a.line_no - b.line_no)
      .map((l) => {
        const m = state.sku_matches.find((x) => lc(x.external_sku) === lc(l.sku));
        const our = m ? m.our_sku : l.sku;
        const item = state.items.find((i) => lc(i.sku) === lc(our));
        const product = (state.products || []).find((p) => lc(p.sku) === lc(our));
        const shipped = item ? -state.movements.filter((mv) => mv.order_id === l.order_id && mv.item_id === item.id)
          .reduce((s, mv) => s + mv.qty_change, 0) : 0;
        return {
          ...l, matched_sku: m ? m.our_sku : null,
          item_id: item ? item.id : null, item_name: item ? item.name : null, item_unit: item ? item.unit : null,
          product_id: product ? product.id : null, product_name: product ? product.name : null, shipped,
        };
      });
  }

  // One row per order with totals and progress (like the order_summary view).
  function orderSummaries(state) {
    ensureOrders(state);
    return state.orders.map((o) => {
      const ls = orderLineStatus(state, o.id);
      const mv = state.movements.filter((m) => m.order_id === o.id);
      const shipped = -mv.reduce((s, m) => s + m.qty_change, 0);
      const allDone = ls.length > 0 && ls.every((l) => l.shipped >= l.quantity);
      return {
        ...o, line_count: ls.length, requested: ls.reduce((s, l) => s + l.quantity, 0),
        unmatched_lines: ls.filter((l) => !l.item_id && !l.product_id).length, shipped,
        last_shipped_at: mv.length ? mv.map((m) => m.created_at).sort().pop() : null,
        progress: o.status === 'cancelled' ? 'cancelled' : shipped === 0 ? 'open' : allDone ? 'packed' : 'partly_packed',
        event_date_changed: !!(o.event_date && o.original_event_date && o.event_date !== o.original_event_date),
        event_cancelled: ['cancelled', 'canceled'].includes(o.ohq_event_status || ''),
      };
    });
  }

  const ORDER_PROGRESS = { open: 'To pack', partly_packed: 'Partly packed', packed: 'Packed', cancelled: 'Cancelled', shipped_in_shipstation: 'Shipped in ShipStation' };

  // ---- reading a ShipStation export (any CSV with one row per order line) ----
  const ORDER_FIELDS = [
    { key: 'order_number', label: 'Order number', required: true, aliases: ['ordernumber', 'orderno', 'ordernum', 'order', 'orderid'] },
    { key: 'sku', label: 'SKU', required: true, aliases: ['sku', 'itemsku', 'productsku', 'linesku', 'itemcode', 'productcode'] },
    { key: 'quantity', label: 'Quantity', required: true, aliases: ['quantity', 'qty', 'itemquantity', 'itemqty', 'quantityordered', 'qtyordered'] },
    { key: 'name', label: 'Item name', aliases: ['itemname', 'productname', 'name', 'item', 'itemdescription', 'description', 'itemtitle'] },
    { key: 'order_date', label: 'Order date', aliases: ['orderdate', 'dateorderdate', 'date', 'orderdatetime', 'createdat', 'created', 'orderedat'] },
    { key: 'event', label: 'Event / ship-to', aliases: ['event', 'eventname', 'hackathon', 'shiptocompany', 'company', 'store', 'storename'] },
    { key: 'country', label: 'Country', aliases: ['country', 'shiptocountry', 'countrycode', 'shiptocountrycode', 'shippingcountry', 'destinationcountry'] },
    // ship-to details for labels
    { key: 'ship_name', label: 'Ship-to name', group: 'ship', aliases: ['shiptoname', 'recipientname', 'recipient', 'shipname', 'customername', 'buyername', 'fullname', 'shiptofullname'] },
    { key: 'address1', label: 'Address line 1', group: 'ship', aliases: ['shiptoaddress1', 'shiptoaddressline1', 'address1', 'addressline1', 'shiptostreet1', 'street1', 'shiptoaddress', 'address', 'street'] },
    { key: 'address2', label: 'Address line 2', group: 'ship', aliases: ['shiptoaddress2', 'shiptoaddressline2', 'address2', 'addressline2', 'shiptostreet2', 'street2'] },
    { key: 'address3', label: 'Address line 3', group: 'ship', aliases: ['shiptoaddress3', 'shiptoaddressline3', 'address3', 'addressline3', 'shiptostreet3', 'street3'] },
    { key: 'city', label: 'City', group: 'ship', aliases: ['shiptocity', 'city', 'town'] },
    { key: 'state', label: 'State', group: 'ship', aliases: ['shiptostate', 'shiptostateprovince', 'state', 'stateprovince', 'province', 'region', 'shiptoprovince'] },
    { key: 'postal_code', label: 'PIN / postal code', group: 'ship', aliases: ['shiptopostalcode', 'shiptozip', 'shiptozipcode', 'shiptopincode', 'postalcode', 'zip', 'zipcode', 'postcode', 'pincode'] },
    { key: 'phone', label: 'Phone', group: 'ship', aliases: ['shiptophone', 'shiptophonenumber', 'phone', 'phonenumber', 'mobile', 'recipientphone', 'contactnumber'] },
  ];
  const compact = (h) => String(h || '').toLowerCase().replace(/[^a-z0-9]/g, '');

  // Best guess of which column holds which field. Returns { field: columnIndex | -1 }.
  function guessOrderColumns(headers) {
    const keys = headers.map(compact), used = new Set(), map = {};
    for (const f of ORDER_FIELDS) {
      map[f.key] = -1;
      for (const a of f.aliases) {
        const i = keys.findIndex((k, n) => k === a && !used.has(n));
        if (i >= 0) { map[f.key] = i; used.add(i); break; }
      }
    }
    return map;
  }

  // ShipStation dates look like 11/18/2026 10:15 AM (month first) or 2026-11-18. Returns YYYY-MM-DD or null.
  function parseOrderDate(value) {
    const s = clean(value);
    if (!s) return null;
    let y, m, d, x;
    if ((x = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(s))) { y = +x[1]; m = +x[2]; d = +x[3]; }
    else if ((x = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})/.exec(s))) {
      y = +x[3] < 100 ? 2000 + +x[3] : +x[3];
      if (+x[1] > 12) { d = +x[1]; m = +x[2]; } else { m = +x[1]; d = +x[2]; }
    } else {
      const t = Date.parse(s);
      if (isNaN(t)) return null;
      const dt = new Date(t); y = dt.getFullYear(); m = dt.getMonth() + 1; d = dt.getDate();
    }
    const iso = `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    return validDate(iso) ? iso : null;
  }

  const INDIA = ['india', 'in', 'ind'];

  // Turn the CSV table into order rows using the chosen columns.
  // opts.countries: a list of country values to keep (case-insensitive); empty = keep all.
  function orderRowsFromTable(table, map, opts = {}) {
    const keep = (opts.countries || []).map(lc);
    const get = (r, key) => (map[key] >= 0 ? clean(r[map[key]]) : '');
    let otherCountry = 0;
    const rows = [];
    for (const r of table.slice(1)) {
      if (!ORDER_FIELDS.some((f) => get(r, f.key))) continue;
      if (keep.length && map.country >= 0 && !keep.includes(lc(get(r, 'country')))) { otherCountry++; continue; }
      const row = {
        order_number: get(r, 'order_number'), sku: get(r, 'sku'), quantity: get(r, 'quantity'), name: get(r, 'name'),
        order_date: parseOrderDate(get(r, 'order_date')), event: get(r, 'event'), country: get(r, 'country'),
      };
      for (const k of SHIP_KEYS) { const v = get(r, k); if (v) row[k] = v; }
      rows.push(row);
    }
    return { rows, otherCountry };
  }

  // ---------- sample data for demo ----------
  function sampleState(user) {
    const state = emptyState();
    let t = Date.now() - 6 * 86400000;
    const ctx = { ...defaultCtx(user, true), now: () => new Date((t += 3 * 3600000)).toISOString() };
    const items = [
      ['PZ-KB-K120', 'Mechanical keyboard', 'prizes', 'K120-US', 'pcs', 10, 42],
      ['PZ-IOT-KIT', 'IoT starter kit', 'prizes', 'IOT-SK-2', 'set', 5, 24],
      ['PZ-ESP32', 'ESP32 development kit', 'prizes', 'ESP32-DEVKITC', 'pcs', 15, 60],
      ['PZ-HWW-1', 'Hardware wallet', 'prizes', 'HW1-GRY', 'pcs', 10, 30],
      ['PR-STK-LOGO', 'MLH logo sticker', 'print', null, 'pcs', 500, 5000],
      ['PR-PC-2026', 'Season 2026 postcard', 'print', null, 'pcs', 200, 1500],
      ['PR-FLY-A5', 'Hackathon flyer A5', 'print', null, 'pcs', 300, 2000],
      ['SW-TEE-M', 'Partner t-shirt (M)', 'swag', null, 'pcs', 20, 120],
      ['SW-STK-GH', 'Partner sticker pack', 'swag', null, 'pack', 50, 400],
      ['CS-TAPE-48', 'Packing tape 48mm', 'consumables', null, 'roll', 12, 60],
      ['CS-CUTTER', 'Box cutter', 'consumables', null, 'pcs', 4, 10],
      ['CS-ZIP-M', 'Zipper bag (medium)', 'consumables', '20x25cm', 'pcs', 200, 1000],
      ['EV-TCLOTH', 'MLH table cloth', 'event_supplies', '6ft', 'pcs', 4, 12],
      ['EV-BANNER', 'MLH vinyl banner', 'event_supplies', '3x1m', 'pcs', 2, 6],
      ['EV-STANDEE', 'MLH roll-up standee', 'event_supplies', null, 'pcs', 2, 8],
      ['EV-HWLAB-1', 'Hardware lab kit', 'event_supplies', 'Lab box A', 'set', 1, 3],
    ];
    const ids = {};
    for (const [sku, name, category, model_number, unit, reorder_level, opening_qty] of items) {
      ids[sku] = createItem(state, { sku, name, category, model_number, unit, reorder_level, opening_qty }, ctx).item.id;
    }
    const lines = (arr) => arr.map(([sku, quantity]) => ({ item_id: ids[sku], quantity }));
    recordBatch(state, { type: 'ship', reference: 'ORD-10421', party: 'HackIndia Delhi', lines: lines([['PR-STK-LOGO', 800], ['PR-FLY-A5', 300], ['CS-ZIP-M', 120], ['EV-TCLOTH', 4], ['EV-BANNER', 2], ['EV-STANDEE', 3]]) }, ctx);
    recordBatch(state, { type: 'ship', reference: 'ORD-10433', party: 'Partner: hardware sponsor', lines: lines([['PZ-HWW-1', 22], ['PZ-KB-K120', 5]]) }, ctx);
    recordBatch(state, { type: 'inward', reason: 'Purchase order', reference: 'PO-2231', party: 'Sticker Mule', lines: lines([['PR-STK-LOGO', 2000]]) }, ctx);
    recordBatch(state, { type: 'inward', reason: 'Event return', reference: 'ORD-10421', party: 'HackIndia Delhi', lines: lines([['EV-TCLOTH', 4], ['EV-BANNER', 1]]) }, ctx);
    recordBatch(state, { type: 'scrap', reason: 'Outdated', note: '2025 season design', lines: lines([['PR-PC-2026', 1350]]) }, ctx);
    importOrders(state, [
      { order_number: 'ORD-10440', order_date: '2026-11-14', event: 'Hack Mumbai', country: 'IN', sku: 'PZ-ESP32', name: 'ESP32 dev kit', quantity: 12 },
      { order_number: 'ORD-10440', sku: 'PZ-IOT-KIT', quantity: 2 },
      { order_number: 'ORD-10452', order_date: '2026-11-18', event: 'HackIndia Bengaluru', country: 'IN', sku: 'PR-STK-LOGO', name: 'MLH Logo Sticker', quantity: 300,
        ship_name: 'Event Organiser', address1: 'Hall 2, Tech Park', address2: 'Outer Ring Road', city: 'Bengaluru', state: 'KA', postal_code: '560103', phone: '+91 90000 00000' },
      { order_number: 'ORD-10452', sku: 'GH-OCTO-STK', name: 'GitHub Octocat Stickers', quantity: 200 },
      { order_number: 'ORD-10452', sku: 'MLH Winner Pin', name: 'MLH Winner Pin', quantity: 10 },
      { order_number: 'ORD-10452', sku: 'EV-TCLOTH', name: 'Table cloth', quantity: 2 },
    ], ctx);
    const ord = (n) => state.orders.find((o) => o.order_number === n).id;
    recordBatch(state, { type: 'ship', order_id: ord('ORD-10440'), party: 'Hack Mumbai', lines: lines([['PZ-ESP32', 12], ['PZ-IOT-KIT', 2], ['CS-TAPE-48', 4]]) }, ctx);
    recordMovement(state, { item_id: ids['CS-TAPE-48'], type: 'adjust', quantity: 54, note: 'Monthly count' }, ctx);
    for (const sku of ['Cloudflare Sticker', 'Cloudflare Postcard', 'Solana Unruggable Hardware Wallets', 'DigiKey Hardware Lab Box 1',
      'Sharpies (Multiple Colors)', 'MLH 6x9 Letter Envelope', 'GitHub Octocat Stickers', 'Hack Day Flyer', 'MLH Winner Pin', 'Blue Tablecloth']) {
      addProduct(state, { sku }, ctx, 'csv');
    }
    return state;
  }

  // ---------- shipping deadline (same rule as the Slack alert in supabase/functions/_shared/shipstation-ohq/alerts.ts)
  // An order should ship at least `leadDays` days before its event; it needs shipping once today is on or
  // after that date and it isn't fully packed. Dates are YYYY-MM-DD.
  const DEFAULT_SHIP_LEAD_DAYS = 10;
  function shipByDate(eventDate, leadDays = DEFAULT_SHIP_LEAD_DAYS) {
    if (!eventDate || !/^\d{4}-\d{2}-\d{2}$/.test(eventDate)) return null;
    const t = Date.UTC(+eventDate.slice(0, 4), +eventDate.slice(5, 7) - 1, +eventDate.slice(8, 10)) - leadDays * 86400000;
    return new Date(t).toISOString().slice(0, 10);
  }
  function needsShipping(o, today, leadDays = DEFAULT_SHIP_LEAD_DAYS) {
    if (!o || o.status !== 'open' || !(o.progress === 'open' || o.progress === 'partly_packed') || o.event_cancelled) return false;
    const by = shipByDate(o.event_date, leadDays);
    return !!by && today >= by;
  }

  // ---------- on order (same rules as the reorders table / items_on_order view in the database)
  // Someone marked a low-stock item as ordered. It stays on order until stock for it is inwarded (an event
  // return doesn't count) or someone clears it; after 21 days without a delivery it is "overdue".
  const REORDER_OVERDUE_DAYS = 21;
  function deliveredSince(state, itemId, since) {
    return state.movements.some((m) => m.item_id === itemId && m.type === 'inward' && m.created_at > since && m.reason !== EVENT_RETURN);
  }
  function onOrderMap(state, nowIso = new Date().toISOString()) {
    const out = new Map();
    for (const r of state.reorders || []) {
      if (r.cleared_at || deliveredSince(state, r.item_id, r.ordered_at)) continue;
      out.set(r.item_id, { ordered_at: r.ordered_at, ordered_by: r.ordered_by, overdue: Date.parse(nowIso) - Date.parse(r.ordered_at) > REORDER_OVERDUE_DAYS * 86400000 });
    }
    return out;
  }
  function markOrdered(state, itemId, ctx) {
    const item = state.items.find((i) => i.id === itemId && i.is_active);
    if (!item) throw new InventoryError('That item doesn\'t exist or is archived.');
    if (!state.reorders) state.reorders = [];
    const now = ctx.now();
    for (const r of state.reorders) if (r.item_id === itemId && !r.cleared_at && deliveredSince(state, itemId, r.ordered_at)) { r.cleared_at = now; r.cleared_by = 'delivered'; }
    const open = state.reorders.find((r) => r.item_id === itemId && !r.cleared_at);
    const current = onOrderMap(state, now).get(itemId);
    if (open && current && !current.overdue) return { status: 'already', ordered_at: open.ordered_at, ordered_by: open.ordered_by };
    if (open) { open.cleared_at = now; open.cleared_by = 'ordered again'; }
    const r = { id: ctx.newId(), item_id: itemId, ordered_at: now, ordered_by: ctx.user, source: 'app', cleared_at: null, cleared_by: null };
    state.reorders.push(r);
    return { status: 'marked', ordered_at: r.ordered_at, ordered_by: r.ordered_by };
  }
  function clearOrdered(state, itemId, ctx) {
    let found = false;
    for (const r of state.reorders || []) if (r.item_id === itemId && !r.cleared_at) { r.cleared_at = ctx.now(); r.cleared_by = ctx.user; found = true; }
    return found;
  }

  return {
    REORDER_OVERDUE_DAYS, onOrderMap, markOrdered, clearOrdered,
    DEFAULT_SHIP_LEAD_DAYS, shipByDate, needsShipping,
    CATEGORIES, CATEGORY_HINTS, RETURNABLE_CATEGORY, TYPES, BATCH_TYPES,
    INWARD_SOURCES, REF_REQUIRED_SOURCES, EVENT_RETURN, SCRAP_REASONS, UNITS,
    InventoryError, wholeNumber, normalizeItem, normalizeOpening, normalizeCategory, validateHeader,
    emptyState, defaultCtx, balanceOf, statusFor, stockLevels,
    recordMovement, recordBatch, reverseMovement, createItem, updateItem, setItemActive, importItems, upgradePerms, effectivePerms,
    normalizeProduct, findProduct, addProduct, removeProduct, importProducts,
    PERMISSIONS, ROLES, ROLE_PERMS, samePerms,
    ensureOrders, importOrders, matchSku, setOrderStatus, deleteOrder, orderLineStatus, orderSummaries, ORDER_PROGRESS,
    ORDER_FIELDS, guessOrderColumns, parseOrderDate, orderRowsFromTable, INDIA, orderAddress, labelLines,
    parseCSV, rowsFromCSV, toCSV, CSV_TEMPLATE, sampleState,
  };
});
