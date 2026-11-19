/*
 * Data layer. Two interchangeable stores with the same methods:
 *   LocalStore    — demo mode, saves to this browser (localStorage)
 *   SupabaseStore — live mode, shared database with logins
 */
(function () {
  'use strict';
  const L = window.InvLogic;
  const DEMO_KEY = 'warehouse-inventory-demo-v3';
  const SUPABASE_CDN = 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2';

  function filterMovements(list, opts) {
    let out = list;
    if (opts.itemId) out = out.filter((m) => m.item_id === opts.itemId);
    if (opts.type) out = out.filter((m) => m.type === opts.type);
    if (opts.from) out = out.filter((m) => m.created_at >= opts.from);
    if (opts.to) out = out.filter((m) => m.created_at < opts.to);
    return out;
  }

  // ------------------------------------------------------------------ demo
  class LocalStore {
    constructor() {
      this.mode = 'demo';
      this.user = { email: 'Demo user' };
      this.isAdmin = true; // in demo mode you are the admin
      this.ctx = L.defaultCtx('Demo user', true);
      try {
        const raw = localStorage.getItem(DEMO_KEY);
        this.state = raw ? JSON.parse(raw) : L.sampleState('Demo user');
      } catch (e) {
        this.state = L.sampleState('Demo user');
      }
      this._save();
    }
    _save() { try { localStorage.setItem(DEMO_KEY, JSON.stringify(this.state)); } catch (e) { /* storage unavailable */ } }
    async init() { return this.user; }
    async signOut() {}
    async listStock() { return L.stockLevels(this.state).sort((a, b) => a.name.localeCompare(b.name)); }
    async listMovements(opts = {}) {
      const items = new Map(this.state.items.map((i) => [i.id, i]));
      const list = filterMovements(this.state.movements, opts)
        .slice()
        .sort((a, b) => (b.created_at.localeCompare(a.created_at)) || b.id - a.id)
        .slice(0, opts.limit || 1000);
      return list.map((m) => {
        const i = items.get(m.item_id);
        return { ...m, item: i ? { name: i.name, sku: i.sku, unit: i.unit, category: i.category } : null };
      });
    }
    async isReversed(id) { return this.state.movements.some((m) => m.reverses_id === id); }
    async createItem(input) { const r = L.createItem(this.state, input, this.ctx); this._save(); return r.item; }
    async updateItem(id, patch) { const r = L.updateItem(this.state, id, patch); this._save(); return r; }
    async recordMovement(input) { const r = L.recordMovement(this.state, input, this.ctx); this._save(); return r; }
    async recordBatch(input) { const r = L.recordBatch(this.state, input, this.ctx); this._save(); return r; }
    async reverseMovement(id, note) { const r = L.reverseMovement(this.state, id, note, this.ctx); this._save(); return r; }
    async importItems(rows) { const n = L.importItems(this.state, rows, this.ctx); this._save(); return n; }
    async listProducts() { return (this.state.products || []).slice().sort((a, b) => a.name.localeCompare(b.name)); }
    async addProduct(input) { const r = L.addProduct(this.state, input, this.ctx); this._save(); return r; }
    async removeProduct(id) { L.removeProduct(this.state, id, this.ctx); this._save(); }
    async importProducts(rows) { const n = L.importProducts(this.state, rows, this.ctx); this._save(); return n; }
    resetEmpty() { this.state = L.emptyState(); this._save(); }
    resetSample() { this.state = L.sampleState('Demo user'); this._save(); }
  }

  // ------------------------------------------------------------------ live
  function loadScript(src) {
    return new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = src; s.onload = resolve;
      s.onerror = () => reject(new Error('Could not load the database library. Check your internet connection.'));
      document.head.appendChild(s);
    });
  }
  // Accepts a pasted URL with extra bits (e.g. ".../rest/v1/" or the dashboard link) and keeps only the project address.
  function cleanUrl(raw) {
    const s = String(raw).trim();
    const dash = s.match(/supabase\.com\/dashboard\/project\/([a-z0-9]+)/i);
    if (dash) return `https://${dash[1]}.supabase.co`;
    try { return new URL(s).origin; } catch (e) { return s; }
  }
  function check(res) {
    if (res.error) throw new Error(res.error.message || 'Something went wrong talking to the database.');
    return res.data;
  }

  class SupabaseStore {
    constructor(cfg) { this.mode = 'live'; this.cfg = cfg; }
    async init() {
      if (!window.supabase) await loadScript(SUPABASE_CDN);
      this.sb = window.supabase.createClient(cleanUrl(this.cfg.SUPABASE_URL), this.cfg.SUPABASE_ANON_KEY.trim());
      const { data } = await this.sb.auth.getSession();
      this.user = data.session ? { email: data.session.user.email } : null;
      if (this.user) await this._loadRole();
      return this.user;
    }
    async _loadRole() {
      const { data, error } = await this.sb.rpc('is_admin');
      this.isAdmin = !error && data === true;
    }
    async signIn(email, password) {
      const { data, error } = await this.sb.auth.signInWithPassword({ email, password });
      if (error) throw new Error(error.message === 'Invalid login credentials' ? 'Wrong email or password.' : error.message);
      this.user = { email: data.user.email };
      await this._loadRole();
      return this.user;
    }
    async signOut() { await this.sb.auth.signOut(); this.user = null; this.isAdmin = false; }
    async listStock() {
      return check(await this.sb.from('stock_levels').select('*').order('name'));
    }
    async listMovements(opts = {}) {
      let q = this.sb.from('movements').select('*, item:items(name, sku, unit, category)')
        .order('created_at', { ascending: false }).order('id', { ascending: false })
        .limit(opts.limit || 1000);
      if (opts.itemId) q = q.eq('item_id', opts.itemId);
      if (opts.type) q = q.eq('type', opts.type);
      if (opts.from) q = q.gte('created_at', opts.from);
      if (opts.to) q = q.lt('created_at', opts.to);
      return check(await q);
    }
    async isReversed(id) {
      const rows = check(await this.sb.from('movements').select('id').eq('reverses_id', id).limit(1));
      return rows.length > 0;
    }
    async createItem(input) {
      const d = L.normalizeItem(input);
      const opening = L.normalizeOpening(input.opening_qty);
      return check(await this.sb.rpc('create_item', {
        p_sku: d.sku, p_name: d.name, p_category: d.category, p_kind: d.kind, p_model_number: d.model_number,
        p_unit: d.unit, p_reorder_level: d.reorder_level, p_notes: d.notes, p_opening_qty: opening,
      }));
    }
    async updateItem(id, patch) {
      const d = L.normalizeItem({ sku: 'x', ...patch });
      const body = { name: d.name, category: d.category, kind: d.kind, model_number: d.model_number, unit: d.unit, reorder_level: d.reorder_level, notes: d.notes };
      if ('is_active' in patch) body.is_active = !!patch.is_active;
      return check(await this.sb.from('items').update(body).eq('id', id).select().single());
    }
    async recordMovement(input) {
      const qty = L.wholeNumber(input.quantity, input.type === 'adjust' ? 'Counted quantity' : 'Quantity');
      return check(await this.sb.rpc('record_movement', {
        p_item_id: input.item_id, p_type: input.type, p_quantity: qty,
        p_reason: input.reason || null, p_reference: input.reference || null, p_note: input.note || null,
      }));
    }
    async recordBatch(input) {
      L.validateHeader(input.type, input);
      const lines = (input.lines || []).map((l, i) => {
        if (!l.item_id) throw new Error(`Line ${i + 1}: please choose an item.`);
        let q;
        try { q = L.wholeNumber(l.quantity, 'Quantity'); } catch (e) { throw new Error(`Line ${i + 1}: ${e.message}`); }
        return { item_id: l.item_id, quantity: q };
      });
      return check(await this.sb.rpc('record_batch', {
        p_type: input.type, p_lines: lines, p_reason: input.reason || null,
        p_reference: input.reference || null, p_party: input.party || null, p_note: input.note || null,
      }));
    }
    async reverseMovement(id, note) {
      return check(await this.sb.rpc('reverse_movement', { p_movement_id: Number(id), p_note: note || null }));
    }
    async importItems(rows) {
      const clean = rows.map((r) => ({ ...L.normalizeItem(r), opening_qty: L.normalizeOpening(r.opening_qty) }));
      return check(await this.sb.rpc('import_items', { p_rows: clean }));
    }
    async listProducts() {
      return check(await this.sb.from('products').select('*').order('name').limit(5000));
    }
    async addProduct(input) {
      const d = L.normalizeProduct(input);
      return check(await this.sb.rpc('add_product', { p_sku: d.sku, p_name: d.name }));
    }
    async removeProduct(id) { check(await this.sb.rpc('remove_product', { p_id: id })); }
    async importProducts(rows) {
      const clean = [];
      for (const r of rows) { try { clean.push(L.normalizeProduct(r)); } catch (e) { /* skip blank rows */ } }
      return check(await this.sb.rpc('import_products', { p_rows: clean }));
    }
  }

  window.createStore = function () {
    const cfg = window.APP_CONFIG || {};
    if (cfg.SUPABASE_URL && cfg.SUPABASE_ANON_KEY) return new SupabaseStore(cfg);
    return new LocalStore();
  };
})();
