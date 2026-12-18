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
  const PHOTO_BUCKET = 'item-photos';

  // Photos are only for identifying an item, so they are squeezed hard before upload:
  // at most 800px on the longest side and about 60 KB. If a photo is still too big,
  // quality is lowered step by step, then the size is reduced, until it fits.
  const PHOTO_MAX_SIDE = 800;
  const PHOTO_TARGET_BYTES = 60 * 1024;
  const PHOTO_MIN_SIDE = 240;
  const toJpeg = (c, q) => new Promise((res) => c.toBlob(res, 'image/jpeg', q));
  function loadImage(file) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Could not read that photo. Try a JPG or PNG.')); };
      img.src = url;
    });
  }
  async function prepareImage(file, maxSide = PHOTO_MAX_SIDE, target = PHOTO_TARGET_BYTES) {
    if (!file || !/^image\/(jpeg|png|webp|gif)$/i.test(file.type)) throw new Error('Please choose a JPG, PNG or WebP photo.');
    if (file.size > 30 * 1024 * 1024) throw new Error('That photo is too large (over 30 MB).');
    const img = await loadImage(file);
    const longest = Math.max(img.naturalWidth, img.naturalHeight);
    if (!longest) throw new Error('Could not read that photo.');
    let side = Math.min(maxSide, longest);
    let best = null;
    for (;;) {
      const scale = side / longest;
      const c = document.createElement('canvas');
      c.width = Math.max(1, Math.round(img.naturalWidth * scale));
      c.height = Math.max(1, Math.round(img.naturalHeight * scale));
      const ctx = c.getContext('2d');
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height); // transparent PNGs get a white background
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(img, 0, 0, c.width, c.height);
      for (const q of [0.72, 0.6, 0.5, 0.4]) {
        const b = await toJpeg(c, q);
        if (!b) throw new Error('Could not read that photo.');
        if (!best || b.size < best.size) best = b;
        if (b.size <= target) return b;
      }
      if (side <= PHOTO_MIN_SIDE) return best; // smallest sensible size; keep the best effort
      side = Math.max(PHOTO_MIN_SIDE, Math.round(side * 0.75));
    }
  }
  const blobToDataUrl = (b) => new Promise((res) => { const r = new FileReader(); r.onload = () => res(r.result); r.readAsDataURL(b); });

  function filterMovements(list, opts) {
    let out = list;
    if (opts.itemId) out = out.filter((m) => m.item_id === opts.itemId);
    if (opts.orderId) out = out.filter((m) => m.order_id === opts.orderId);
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
      this.access = { role: 'admin', perms: L.ROLE_PERMS.admin.slice(), full_name: 'Demo user', is_active: true };
      this.ctx = L.defaultCtx('Demo user', true);
      try {
        const raw = localStorage.getItem(DEMO_KEY);
        this.state = raw ? JSON.parse(raw) : L.sampleState('Demo user');
      } catch (e) {
        this.state = L.sampleState('Demo user');
      }
      L.ensureOrders(this.state);
      this._save();
    }
    _save() { try { localStorage.setItem(DEMO_KEY, JSON.stringify(this.state)); } catch (e) { /* storage unavailable */ } }
    async init() { return this.user; }
    async signOut() {}
    async listStock() {
      const onOrder = L.onOrderMap(this.state);
      return L.stockLevels(this.state).map((i) => ({ ...i, on_order: onOrder.get(i.id) || null })).sort((a, b) => a.name.localeCompare(b.name));
    }
    async markOrdered(itemId) { const r = L.markOrdered(this.state, itemId, this.ctx); this._save(); return r; }
    async clearOrdered(itemId) { const r = L.clearOrdered(this.state, itemId, this.ctx); this._save(); return r; }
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
    async updateItem(id, patch) { const r = L.updateItem(this.state, id, patch, this.ctx); this._save(); return r; }
    async setItemActive(id, active) { const r = L.setItemActive(this.state, id, active); this._save(); return r; }
    async recordMovement(input) { const r = L.recordMovement(this.state, input, this.ctx); this._save(); return r; }
    async recordBatch(input) { const r = L.recordBatch(this.state, input, this.ctx); this._save(); return r; }
    async reverseMovement(id, note) { const r = L.reverseMovement(this.state, id, note, this.ctx); this._save(); return r; }
    async importItems(rows) { const n = L.importItems(this.state, rows, this.ctx); this._save(); return n; }
    async listProducts() { return (this.state.products || []).slice().sort((a, b) => a.name.localeCompare(b.name)); }
    async addProduct(input) { const r = L.addProduct(this.state, input, this.ctx); this._save(); return r; }
    async removeProduct(id) { L.removeProduct(this.state, id, this.ctx); this._save(); }
    async importProducts(rows) { const n = L.importProducts(this.state, rows, this.ctx); this._save(); return n; }
    // Orders
    async listOrders() {
      return L.orderSummaries(this.state).sort((a, b) => String(b.order_date || '').localeCompare(String(a.order_date || '')) || b.created_at.localeCompare(a.created_at));
    }
    async getOrder(id) {
      const order = L.orderSummaries(this.state).find((o) => o.id === id);
      if (!order) throw new Error('Order not found.');
      return { order, lines: L.orderLineStatus(this.state, id), movements: await this.listMovements({ orderId: id }), address: L.orderAddress(this.state, id) };
    }
    async listOrderLines(ids) { return ids.flatMap((id) => L.orderLineStatus(this.state, id)); }
    async listOrderAddresses(ids) { return (ids ? ids.map((id) => L.orderAddress(this.state, id)) : (L.ensureOrders(this.state).order_addresses)).filter(Boolean); }
    async importOrders(rows) { const r = L.importOrders(this.state, rows, this.ctx); this._save(); return r; }
    async matchSku(ext, our) { L.matchSku(this.state, ext, our, this.ctx); this._save(); }
    async setOrderStatus(id, status) { const r = L.setOrderStatus(this.state, id, status, this.ctx); this._save(); return r; }
    async deleteOrder(id) { L.deleteOrder(this.state, id, this.ctx); this._save(); }
    async shipstation() { throw new Error('ShipStation sync needs the live database. In demo mode, import a CSV instead.'); }
    // Photos (demo keeps a small copy in this browser)
    async setItemPhoto(itemId, file) {
      const item = this.state.items.find((i) => i.id === itemId); if (!item) throw new Error('Item not found.');
      const before = item.photo_path;
      item.photo_path = await blobToDataUrl(await prepareImage(file));
      try { localStorage.setItem(DEMO_KEY, JSON.stringify(this.state)); }
      catch (e) { item.photo_path = before; throw new Error('This browser has no room for more demo photos.'); }
    }
    async removeItemPhoto(itemId) {
      const item = this.state.items.find((i) => i.id === itemId); if (item) { item.photo_path = null; this._save(); }
    }
    async photoUrls(paths) { const m = {}; paths.forEach((p) => { if (p) m[p] = p; }); return m; }
    // Team (demo only keeps it in this browser; the live version creates real logins)
    _team() {
      if (!this.state.team) this.state.team = [{ user_id: 'demo', email: 'Demo user', full_name: 'Demo user', role: 'admin', perms: L.ROLE_PERMS.admin.slice(), is_active: true, created_at: new Date().toISOString() }];
      this.state.team.forEach((u) => { u.perms = L.effectivePerms(u.role, u.perms); }); // older saved demos used "manage_items"
      return this.state.team;
    }
    _guardAdmin(team) {
      if (!team.some((u) => u.is_active && u.perms.includes('manage_users'))) throw new Error('There must always be at least one active admin who can manage users.');
    }
    async listTeam() { return this._team().slice(); }
    async createUser(u) {
      const email = String(u.email || '').trim().toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('Enter a valid email address.');
      if (String(u.password || '').length < 8) throw new Error('The temporary password must be at least 8 characters.');
      if (!L.ROLES[u.role]) throw new Error('Please choose a role.');
      if (this._team().some((x) => x.email === email)) throw new Error('A user with this email already exists.');
      this._team().push({ user_id: L.defaultCtx().newId(), email, full_name: u.full_name || null, role: u.role, perms: L.effectivePerms(u.role, u.perms || L.ROLE_PERMS[u.role]), is_active: true, created_at: new Date().toISOString() });
      this._save();
    }
    async setUserAccess(userId, a) {
      if (!L.ROLES[a.role]) throw new Error('Please choose a role.');
      const team = JSON.parse(JSON.stringify(this._team()));
      const u = team.find((x) => x.user_id === userId); if (!u) throw new Error('User not found.');
      Object.assign(u, { full_name: a.full_name || null, role: a.role, perms: L.effectivePerms(a.role, [...new Set(a.perms || L.ROLE_PERMS[a.role])]) });
      this._guardAdmin(team); this.state.team = team; this._save();
    }
    async setUserActive(userId, active) {
      if (userId === 'demo' && !active) throw new Error("You can't deactivate your own account.");
      const team = JSON.parse(JSON.stringify(this._team()));
      const u = team.find((x) => x.user_id === userId); if (!u) throw new Error('User not found.');
      u.is_active = !!active; this._guardAdmin(team); this.state.team = team; this._save();
    }
    async resetPassword(userId, password) {
      if (String(password || '').length < 8) throw new Error('The temporary password must be at least 8 characters.');
    }
    async changeMyPassword() { throw new Error('Passwords only exist in the live version.'); }
    async getSettings() { return {}; }
    async lastSyncRun() { return null; }
    async createViewLink() { throw new Error('View-only links need the live database.'); }
    async listViewLinks() { return []; }
    async revokeViewLink() { throw new Error('View-only links need the live database.'); }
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
      const { data, error } = await this.sb.rpc('my_access');
      const row = !error && Array.isArray(data) ? data[0] : null;
      this.access = row ? { ...row, perms: row.perms || [] } : { role: null, perms: [], is_active: false };
      if (!this.access.is_active) this.access.perms = [];
      else this.access.perms = L.effectivePerms(this.access.role, this.access.perms); // admins: everything
      this.isAdmin = this.access.perms.includes('manage_users');
    }
    async _admin(body) {
      const { data, error } = await this.sb.functions.invoke('admin-users', { body });
      if (error) {
        let msg = error.message;
        try { const b = await error.context.json(); if (b && b.error) msg = b.error; } catch (e) { /* keep generic message */ }
        throw new Error(msg);
      }
      if (data && data.error) throw new Error(data.error);
      return data;
    }
    async listTeam() { return check(await this.sb.from('user_access').select('*').order('created_at')); }
    // Photos live in a private bucket; the app shows them through short-lived signed links.
    async setItemPhoto(itemId, file) {
      const blob = await prepareImage(file);
      const rows = check(await this.sb.from('items').select('photo_path').eq('id', itemId));
      const old = rows && rows[0] ? rows[0].photo_path : null;
      const path = `${itemId}/${Date.now()}.jpg`;
      const up = await this.sb.storage.from(PHOTO_BUCKET).upload(path, blob, { contentType: 'image/jpeg', upsert: false });
      if (up.error) throw new Error(/row-level|policy|unauthor/i.test(up.error.message) ? "You don't have permission to change photos." : up.error.message);
      const res = await this.sb.from('items').update({ photo_path: path }).eq('id', itemId).select('id');
      if (res.error || !res.data || !res.data.length) {
        await this.sb.storage.from(PHOTO_BUCKET).remove([path]);
        throw new Error(res.error ? res.error.message : "You don't have permission to change photos.");
      }
      if (old) await this.sb.storage.from(PHOTO_BUCKET).remove([old]);
    }
    async removeItemPhoto(itemId) {
      const rows = check(await this.sb.from('items').select('photo_path').eq('id', itemId));
      const old = rows && rows[0] ? rows[0].photo_path : null;
      const res = await this.sb.from('items').update({ photo_path: null }).eq('id', itemId).select('id');
      if (res.error || !res.data || !res.data.length) throw new Error(res.error ? res.error.message : "You don't have permission to change photos.");
      if (old) await this.sb.storage.from(PHOTO_BUCKET).remove([old]);
    }
    async photoUrls(paths) {
      this._urlCache = this._urlCache || {};
      const now = Date.now();
      const need = [...new Set(paths)].filter((p) => p && !(this._urlCache[p] && this._urlCache[p].exp > now));
      if (need.length) {
        const { data, error } = await this.sb.storage.from(PHOTO_BUCKET).createSignedUrls(need, 3600);
        if (!error && data) data.forEach((d) => { if (d.signedUrl) this._urlCache[d.path] = { url: d.signedUrl, exp: now + 50 * 60 * 1000 }; });
      }
      const m = {}; paths.forEach((p) => { if (p && this._urlCache[p]) m[p] = this._urlCache[p].url; }); return m;
    }
    async createUser(u) { return this._admin({ action: 'create', ...u }); }
    async setUserAccess(userId, a) {
      return check(await this.sb.rpc('set_user_access', { p_user_id: userId, p_full_name: a.full_name || null, p_role: a.role, p_perms: a.perms }));
    }
    async setUserActive(userId, active) { return this._admin({ action: 'set_active', user_id: userId, active }); }
    async resetPassword(userId, password) { return this._admin({ action: 'reset_password', user_id: userId, password }); }
    async changeMyPassword(password) {
      if (String(password || '').length < 8) throw new Error('Use at least 8 characters.');
      const { error } = await this.sb.auth.updateUser({ password });
      if (error) throw new Error(error.message);
    }
    async signIn(email, password) {
      const { data, error } = await this.sb.auth.signInWithPassword({ email, password });
      if (error) throw new Error(error.message === 'Invalid login credentials' ? 'Wrong email or password.' : error.message);
      this.user = { email: data.user.email };
      await this._loadRole();
      return this.user;
    }
    async signOut() { await this.sb.auth.signOut(); this.user = null; this.isAdmin = false; this.access = null; }
    async listStock() {
      const [stock, onOrder] = await Promise.all([
        this.sb.from('stock_levels').select('*').order('name'),
        this.sb.from('items_on_order').select('item_id, ordered_at, ordered_by, overdue').limit(5000),
      ]);
      const orders = new Map((onOrder.error ? [] : onOrder.data).map((o) => [o.item_id, o]));
      return check(stock).map((i) => ({ ...i, on_order: orders.get(i.id) || null }));
    }
    // "On order": marked here or from the weekly Slack message; clears itself when stock is inwarded.
    async markOrdered(itemId) { return check(await this.sb.rpc('mark_item_ordered', { p_item_id: itemId })); }
    async clearOrdered(itemId) { return check(await this.sb.rpc('clear_item_ordered', { p_item_id: itemId })); }
    async listMovements(opts = {}) {
      let q = this.sb.from('movements').select('*, item:items(name, sku, unit, category)')
        .order('created_at', { ascending: false }).order('id', { ascending: false })
        .limit(opts.limit || 1000);
      if (opts.itemId) q = q.eq('item_id', opts.itemId);
      if (opts.orderId) q = q.eq('order_id', opts.orderId);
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
        p_sku: d.sku, p_name: d.name, p_category: d.category, p_kind: null, p_model_number: d.model_number,
        p_unit: d.unit, p_reorder_level: d.reorder_level, p_notes: d.notes, p_opening_qty: opening,
      }));
    }
    async updateItem(id, patch) {
      const d = L.normalizeItem(patch);
      return check(await this.sb.rpc('update_item', {
        p_id: id, p_sku: d.sku, p_name: d.name, p_category: d.category, p_kind: null, p_model_number: d.model_number,
        p_unit: d.unit, p_reorder_level: d.reorder_level, p_notes: d.notes,
      }));
    }
    async setItemActive(id, active) {
      return check(await this.sb.rpc('set_item_active', { p_id: id, p_active: !!active }));
    }
    async recordMovement(input) {
      const qty = L.wholeNumber(input.quantity, input.type === 'adjust' ? 'Counted quantity' : 'Quantity');
      return check(await this.sb.rpc('record_movement', {
        p_item_id: input.item_id, p_type: input.type, p_quantity: qty,
        p_reason: input.reason || null, p_reference: input.reference || null, p_note: input.note || null,
      }));
    }
    async recordBatch(input) {
      L.validateHeader(input.type, input.order_id ? { ...input, reference: input.reference || 'order' } : input);
      const lines = (input.lines || []).map((l, i) => {
        if (!l.item_id) throw new Error(`Line ${i + 1}: please choose an item.`);
        let q;
        try { q = L.wholeNumber(l.quantity, 'Quantity'); } catch (e) { throw new Error(`Line ${i + 1}: ${e.message}`); }
        return { item_id: l.item_id, quantity: q };
      });
      return check(await this.sb.rpc('record_batch', {
        p_type: input.type, p_lines: lines, p_reason: input.reason || null,
        p_reference: input.reference || null, p_party: input.party || null, p_note: input.note || null,
        p_order_id: input.order_id || null,
      }));
    }
    async reverseMovement(id, note) {
      return check(await this.sb.rpc('reverse_movement', { p_movement_id: Number(id), p_note: note || null }));
    }
    async importItems(rows) {
      const clean = rows.map((r) => ({ ...L.normalizeItem(r), opening_qty: L.normalizeOpening(r.opening_qty) }));
      return check(await this.sb.rpc('import_items', { p_rows: clean }));
    }
    async listOrders() {
      return check(await this.sb.from('order_summary').select('*')
        .order('order_date', { ascending: false, nullsFirst: false }).order('created_at', { ascending: false }).limit(5000));
    }
    async getOrder(id) {
      const [o, lines, movements, addr] = await Promise.all([
        this.sb.from('order_summary').select('*').eq('id', id).maybeSingle(),
        this.sb.from('order_line_status').select('*').eq('order_id', id).order('line_no'),
        this.listMovements({ orderId: id }),
        this.sb.from('order_addresses').select('*').eq('order_id', id).maybeSingle(),
      ]);
      const order = check(o);
      if (!order) throw new Error('Order not found.');
      return { order, lines: check(lines), movements, address: addr.error ? null : addr.data };
    }
    // Ship-to details are only readable by people who can pack (others get an empty list).
    async listOrderAddresses(ids) {
      let q = this.sb.from('order_addresses').select('order_id, name, city, address1, address2, address3, state, postal_code, phone').limit(5000);
      if (ids) { if (!ids.length) return []; q = q.in('order_id', ids); }
      const { data, error } = await q;
      return error ? [] : data;
    }
    async listOrderLines(ids) {
      if (!ids.length) return [];
      return check(await this.sb.from('order_line_status').select('*').in('order_id', ids).order('line_no').limit(5000));
    }
    async importOrders(rows) { return check(await this.sb.rpc('import_orders', { p_rows: rows })); }
    async matchSku(ext, our) { check(await this.sb.rpc('match_sku', { p_external_sku: ext, p_our_sku: our || null })); }
    async setOrderStatus(id, status) { return check(await this.sb.rpc('set_order_status', { p_order_id: id, p_status: status })); }
    async deleteOrder(id) { check(await this.sb.rpc('delete_order', { p_order_id: id })); }
    // ShipStation API import and OHQ event dates, through the shipstation-sync server function
    // (the ShipStation key is a Supabase secret and never reaches the browser).
    async shipstation(body) {
      const { data, error } = await this.sb.functions.invoke('shipstation-sync', { body });
      if (error) {
        let msg = error.message;
        try { const b = await error.context.json(); if (b && b.error) msg = b.error; } catch (e) { /* keep generic message */ }
        throw new Error(msg);
      }
      if (data && data.error) throw new Error(data.error);
      return data;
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
    // Settings (ship_lead_days) and the last scheduled ShipStation sync.
    async getSettings() {
      const { data } = await this.sb.from('app_settings').select('key, value');
      return Object.fromEntries((data || []).map((r) => [r.key, r.value]));
    }
    async setInventoryOnHold(on) { return check(await this.sb.rpc('set_inventory_on_hold', { p_on: !!on })); }
    async lastSyncRun() {   // the last ShipStation sync (not the weekly low-stock post)
      const { data } = await this.sb.from('sync_runs').select('started_at, finished_at, ok, error, summary').order('started_at', { ascending: false }).limit(10);
      return (data || []).find((r) => !(r.summary && r.summary.kind)) || null;
    }
    // Disposable view-only links (admins). The token comes back once, from create, and is never stored.
    async createViewLink(note, hours, includeAddresses) {
      return check(await this.sb.rpc('create_view_link', { p_note: note || null, p_hours: hours || 5, p_include_addresses: !!includeAddresses }));
    }
    async listViewLinks() { return check(await this.sb.rpc('list_view_links')); }
    async revokeViewLink(id) { check(await this.sb.rpc('revoke_view_link', { p_id: id })); }
  }

  // ------------------------------------------------------------ view-only link
  // Someone opened a view-only link (#/view/<token>). No sign-in. A shared link (017) opens for anyone
  // who has it until it expires or is revoked; an older single-use link gives the first browser a key.
  // The session is kept in this tab (sessionStorage, so a refresh still works). Everything is read from
  // one read-only snapshot; nothing can be changed or downloaded.
  const VIEW_KEY = 'apac-view-link';
  const VIEW_HASH = /^#\/?view\/([0-9a-f]{64})\/?$/i;
  const READ_ONLY = 'This is a view-only link, so nothing can be changed.';

  class ViewStore {
    constructor(cfg, pendingToken) {
      this.mode = 'view'; this.cfg = cfg; this.pendingToken = pendingToken || null;
      this.user = { email: 'View-only link' };
      this.access = { role: 'viewer', perms: [], full_name: 'Guest viewer', is_active: true };
      this.isAdmin = false;
      this.snap = null; this.snapAt = 0;
      this.session = null;
      try { this.session = JSON.parse(sessionStorage.getItem(VIEW_KEY) || 'null'); } catch (e) { this.session = null; }
    }
    async _rpc(fn, args) {
      const res = await fetch(`${cleanUrl(this.cfg.SUPABASE_URL)}/rest/v1/rpc/${fn}`, {
        method: 'POST',
        headers: { apikey: this.cfg.SUPABASE_ANON_KEY.trim(), 'Content-Type': 'application/json' },
        body: JSON.stringify(args),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok) throw new Error((body && body.message) || 'Something went wrong talking to the database.');
      return body;
    }
    async init() {
      if (this.pendingToken) {
        // A fresh link always wins over an older one in this tab.
        const claim = await this._rpc('claim_view_link', { p_token: this.pendingToken });
        this.session = { token: this.pendingToken, secret: claim.secret, expires_at: claim.expires_at };
        try { sessionStorage.setItem(VIEW_KEY, JSON.stringify(this.session)); } catch (e) { /* this tab only */ }
        this.pendingToken = null;
        history.replaceState(null, '', location.pathname + location.search + '#/dashboard'); // keep the token out of the address bar
      }
      await this._load(true);
      return this.user;
    }
    get expiresAt() { return this.snap ? this.snap.expires_at : (this.session && this.session.expires_at); }
    async _load(force) {
      if (!force && this.snap && Date.now() - this.snapAt < 30000) return this.snap;
      if (!this.session) throw new Error('This view-only link has expired. Ask for a new one.');
      this.snap = await this._rpc('view_link_snapshot', { p_token: this.session.token, p_secret: this.session.secret });
      this.snapAt = Date.now();
      return this.snap;
    }
    async signOut() { try { sessionStorage.removeItem(VIEW_KEY); } catch (e) { /* nothing kept */ } this.session = null; this.snap = null; }
    async listStock() { return (await this._load()).stock; }
    async listMovements(opts = {}) { return filterMovements((await this._load()).movements, opts).slice(0, opts.limit || 1000); }
    async isReversed(id) { return (await this._load()).movements.some((m) => m.reverses_id === id); }
    async listProducts() { return (await this._load()).products; }
    async listOrders() { return (await this._load()).orders; }
    async getOrder(id) {
      const s = await this._load();
      const order = s.orders.find((o) => o.id === id);
      if (!order) throw new Error('Order not found.');
      return { order, lines: s.lines.filter((l) => l.order_id === id), movements: filterMovements(s.movements, { orderId: id }),
        address: s.addresses.find((a) => a.order_id === id) || null };
    }
    async listOrderLines(ids) { const s = await this._load(); const set = new Set(ids); return s.lines.filter((l) => set.has(l.order_id)); }
    async listOrderAddresses(ids) { const s = await this._load(); if (!ids) return s.addresses; const set = new Set(ids); return s.addresses.filter((a) => set.has(a.order_id)); }
    async photoUrls() { return {}; } // photos are in a private bucket that needs a sign-in
    async getSettings() { const s = await this._load(); return { inventory_on_hold: !!s.inventory_on_hold }; }
    async lastSyncRun() { return null; }
    async listTeam() { throw new Error(READ_ONLY); }
  }
  ['createItem', 'updateItem', 'setItemActive', 'recordMovement', 'recordBatch', 'reverseMovement', 'importItems', 'addProduct',
    'removeProduct', 'importProducts', 'importOrders', 'matchSku', 'setOrderStatus', 'deleteOrder', 'shipstation', 'setItemPhoto', 'setInventoryOnHold',
    'removeItemPhoto', 'createUser', 'setUserAccess', 'setUserActive', 'resetPassword', 'changeMyPassword',
    'createViewLink', 'listViewLinks', 'revokeViewLink', 'markOrdered', 'clearOrdered'].forEach((m) => {
    ViewStore.prototype[m] = async function () { throw new Error(READ_ONLY); };
  });

  window.createStore = function () {
    const cfg = window.APP_CONFIG || {};
    if (cfg.SUPABASE_URL && cfg.SUPABASE_ANON_KEY) {
      const m = VIEW_HASH.exec(location.hash);
      let open = false;
      try { open = !!sessionStorage.getItem(VIEW_KEY); } catch (e) { /* no storage: no view session */ }
      if (m || open) return new ViewStore(cfg, m && m[1].toLowerCase());
      return new SupabaseStore(cfg);
    }
    return new LocalStore();
  };
})();
