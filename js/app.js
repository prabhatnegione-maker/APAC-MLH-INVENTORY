/* User interface: screens, forms and navigation. All stock rules live in logic.js / the database. */
(function () {
  'use strict';
  const L = window.InvLogic;
  const CFG = window.APP_CONFIG || {};
  const root = document.getElementById('root');

  // ------------------------------------------------------------ helpers
  const $ = (sel, el = document) => el.querySelector(sel);
  const $$ = (sel, el = document) => Array.from(el.querySelectorAll(sel));
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const fmtN = (n) => Number(n || 0).toLocaleString('en-IN');
  const fmtDate = (iso) => iso ? new Date(iso).toLocaleString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—';
  const fmtShort = (iso) => {
    if (!iso) return '—';
    const d = new Date(iso), sameYear = d.getFullYear() === new Date().getFullYear();
    return d.toLocaleString('en-IN', { day: '2-digit', month: 'short', year: sameYear ? undefined : 'numeric', hour: '2-digit', minute: '2-digit' });
  };
  const who = (e) => (e || '').split('@')[0];
  const fmtTime = (iso) => iso ? new Date(iso).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' }) : '—';
  const fmtDay = (iso) => iso ? new Date(iso).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : '—';
  function fmtRel(iso) {
    if (!iso) return '—';
    const s = (Date.now() - new Date(iso).getTime()) / 1000;
    if (s < 60) return 'just now';
    if (s < 3600) return Math.floor(s / 60) + 'm ago';
    if (s < 86400) return Math.floor(s / 3600) + 'h ago';
    if (s < 86400 * 7) return Math.floor(s / 86400) + 'd ago';
    return fmtDay(iso);
  }
  const startOfToday = () => { const d = new Date(); d.setHours(0, 0, 0, 0); return d.toISOString(); };
  const catLabel = (c) => L.CATEGORIES[c] || c;
  const typeLabel = (t) => L.TYPES[t] || t;
  const STATUS_LABEL = { ok: 'In stock', low: 'Low stock', out: 'Out of stock' };
  const onOrderBadge = (i) => !i.on_order ? ''
    : ` <span class="badge ${i.on_order.overdue ? 'low' : 'plain'} on-order" title="Marked as ordered ${esc(fmtDay(i.on_order.ordered_at))} by ${esc(i.on_order.ordered_by)}">${i.on_order.overdue ? 'On order 3+ wks' : 'On order'}</span>`;
  const statusBadge = (i) => i.is_active === false
    ? '<span class="badge plain">Archived</span>'
    : `<span class="badge ${i.status}">${STATUS_LABEL[i.status]}</span>${onOrderBadge(i)}`;
  const typeBadge = (t) => `<span class="badge plain t-${t}">${esc(typeLabel(t))}</span>`;
  const signed = (n) => n > 0 ? `<span class="plus">+${fmtN(n)}</span>` : `<span class="minus">−${fmtN(-n)}</span>`;

  const P = (d) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
  const ICON = {
    grid: P('<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>'),
    box: P('<path d="M21 8l-9-5-9 5v8l9 5 9-5z"/><path d="M3 8l9 5 9-5M12 13v8"/>'),
    out: P('<path d="M12 19V5M5 12l7-7 7 7"/>'),
    in: P('<path d="M12 5v14M19 12l-7 7-7-7"/>'),
    history: P('<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>'),
    upload: P('<path d="M12 15V3M7 8l5-5 5 5"/><path d="M4 15v4a2 2 0 002 2h12a2 2 0 002-2v-4"/>'),
    download: P('<path d="M12 3v12M7 10l5 5 5-5"/><path d="M4 15v4a2 2 0 002 2h12a2 2 0 002-2v-4"/>'),
    search: P('<circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/>'),
    plus: P('<path d="M12 5v14M5 12h14"/>'),
    x: P('<path d="M6 6l12 12M18 6L6 18"/>'),
    left: P('<path d="M15 5l-7 7 7 7"/>'),
    copy: P('<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V5a2 2 0 012-2h8"/>'),
    right: P('<path d="M9 5l7 7-7 7"/>'),
    logout: P('<path d="M15 4h3a2 2 0 012 2v12a2 2 0 01-2 2h-3M10 17l5-5-5-5M15 12H3"/>'),
    users: P('<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20a6.5 6.5 0 0113 0M16 4.5a3.5 3.5 0 010 7M21.5 20a6.5 6.5 0 00-4-6"/>'),
    camera: P('<path d="M4 8h3l2-3h6l2 3h3a1 1 0 011 1v10a1 1 0 01-1 1H4a1 1 0 01-1-1V9a1 1 0 011-1z"/><circle cx="12" cy="13.5" r="3.5"/>'),
    tag: P('<path d="M3 12V4a1 1 0 011-1h8l9 9-9 9z"/><circle cx="7.5" cy="7.5" r="1.5"/>'),
    menu: P('<path d="M4 7h16M4 12h16M4 17h16"/>'),
    moon: P('<path d="M20 14.5A8 8 0 019.5 4a8 8 0 1010.5 10.5z"/>'),
    sun: P('<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>'),
    settings: P('<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 00.3 1.8l.1.1a2 2 0 11-2.8 2.8l-.1-.1a1.7 1.7 0 00-1.8-.3 1.7 1.7 0 00-1 1.5V21a2 2 0 11-4 0v-.1a1.7 1.7 0 00-1.1-1.5 1.7 1.7 0 00-1.8.3l-.1.1a2 2 0 11-2.8-2.8l.1-.1a1.7 1.7 0 00.3-1.8 1.7 1.7 0 00-1.5-1H3a2 2 0 110-4h.1a1.7 1.7 0 001.5-1.1 1.7 1.7 0 00-.3-1.8l-.1-.1a2 2 0 112.8-2.8l.1.1a1.7 1.7 0 001.8.3H9a1.7 1.7 0 001-1.5V3a2 2 0 114 0v.1a1.7 1.7 0 001 1.5 1.7 1.7 0 001.8-.3l.1-.1a2 2 0 112.8 2.8l-.1.1a1.7 1.7 0 00-.3 1.8V9a1.7 1.7 0 001.5 1H21a2 2 0 110 4h-.1a1.7 1.7 0 00-1.5 1z"/>'),
    orders: P('<rect x="5" y="4" width="14" height="17" rx="2"/><path d="M9 4V3h6v1M9 10h6M9 14h6M9 18h3"/>'),
    ship: P('<path d="M2 6h12v10H2zM14 9h4l4 4v3h-8"/><circle cx="6" cy="18" r="2"/><circle cx="18" cy="18" r="2"/>'),
    inward: P('<path d="M12 3v11M7.5 9.5L12 14l4.5-4.5"/><path d="M3 14v5a2 2 0 002 2h14a2 2 0 002-2v-5"/>'),
    scrap: P('<path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/>'),
    cat_prizes: P('<rect x="3" y="8" width="18" height="4" rx="1"/><path d="M5 12v8h14v-8M12 8v12M12 8c-1.5-3-5-4.5-5.5-2S9.5 8 12 8zm0 0c1.5-3 5-4.5 5.5-2S14.5 8 12 8z"/>'),
    cat_print: P('<path d="M14 3H7a2 2 0 00-2 2v14a2 2 0 002 2h10a2 2 0 002-2V8z"/><path d="M14 3v5h5M9 13h6M9 17h6"/>'),
    cat_swag: P('<path d="M8 3l-5 3 2 4 2-1v12h10V9l2 1 2-4-5-3a4 4 0 01-8 0z"/>'),
    cat_consumables: P('<circle cx="6" cy="6" r="2.5"/><circle cx="6" cy="18" r="2.5"/><path d="M8 7.5L20 18M8 16.5L20 6"/>'),
    cat_event_supplies: P('<path d="M5 21V4M5 4h12l-2.5 4L17 12H5"/>'),
  };
  const LOGO = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="#fff" stroke-width="2" stroke-linejoin="round"><path d="M5 8.5l7-4 7 4v7l-7 4-7-4z"/><path d="M5 8.5l7 4 7-4M12 12.5v7"/></svg>';

  function toast(msg, kind) {
    const t = document.createElement('div');
    t.className = 'toast' + (kind === 'error' ? ' error' : '');
    t.textContent = msg;
    $('#toasts').appendChild(t);
    setTimeout(() => t.remove(), kind === 'error' ? 6000 : 3500);
  }

  function download(filename, text) {
    if (store && store.mode === 'view') return toast('Downloads are turned off on view-only links.');
    const blob = new Blob(['﻿' + text], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  // App-wide settings (app_settings), re-read at most once a minute. inventory_on_hold: the physical
  // count is awaited, so stock numbers aren't real yet and orders follow ShipStation (migration 018).
  let appSettings = {}, appSettingsAt = 0;
  async function loadAppSettings(force) {
    if (!force && Date.now() - appSettingsAt < 60000) return appSettings;
    try { appSettings = (await store.getSettings()) || {}; appSettingsAt = Date.now(); } catch (e) { /* keep the last ones */ }
    return appSettings;
  }
  const inventoryOnHold = () => appSettings.inventory_on_hold === true || appSettings.inventory_on_hold === 'true';
  const HOLD_NOTE = `<div class="hold-note" role="status"><b>Physical stock count awaited.</b> Stock calculations are on hold, so the stock numbers here aren't accurate yet. Orders follow ShipStation for now: an order shipped there leaves the To pack list.</div>`;

  const pageHead = (title, sub, actions = '') => `
    <div class="page-head">
      <div><h1>${esc(title)}</h1>${sub ? `<p>${esc(sub)}</p>` : ''}</div>
      <div class="page-actions">${actions}</div>
    </div>${inventoryOnHold() ? HOLD_NOTE : ''}`;

  // ------------------------------------------------------------ overlays
  let openLayers = [];
  function closeTop() { const l = openLayers.pop(); if (l) l(); }
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && openLayers.length) closeTop(); });

  function openModal({ title, body, submitLabel = 'Save', submitClass = 'primary', onSubmit, onMount, onCancel }) {
    const ov = document.createElement('div'); ov.className = 'overlay';
    const m = document.createElement('form'); m.className = 'modal'; m.noValidate = true; m.autocomplete = 'off';
    m.innerHTML = `
      <div class="modal-head"><h2>${esc(title)}</h2><button type="button" class="icon-btn" data-close aria-label="Close">${ICON.x}</button></div>
      <div class="modal-body"><div class="form-error"></div>${body}</div>
      <div class="modal-foot"><button type="button" class="btn" data-close>Cancel</button><button type="submit" class="btn ${submitClass}">${esc(submitLabel)}</button></div>`;
    document.body.append(ov, m);
    let submitted = false;
    const close = () => {
      ov.remove(); m.remove(); openLayers = openLayers.filter((f) => f !== close);
      if (!submitted && onCancel) onCancel();
    };
    openLayers.push(close);
    ov.onclick = close;
    $$('[data-close]', m).forEach((b) => (b.onclick = close));
    m.onsubmit = async (e) => {
      e.preventDefault();
      const btn = $('button[type=submit]', m);
      const err = $('.form-error', m);
      err.textContent = ''; btn.disabled = true;
      try { await onSubmit(new FormData(m), m); submitted = true; close(); }
      catch (ex) { err.textContent = ex.message; }
      finally { btn.disabled = false; }
    };
    if (onMount) onMount(m);
    const first = $('input:not([type=hidden]):not([readonly]), select, textarea', m);
    if (first) first.focus();
    return { close, el: m };
  }

  function confirmModal(title, text, label, cls, action) {
    openModal({ title, body: `<p style="margin:0;color:var(--text-2)">${esc(text)}</p>`, submitLabel: label, submitClass: cls, onSubmit: action });
  }

  // ------------------------------------------------------------ app state & routing
  let store, user, routeSeq = 0;
  const can = (p) => !!(store && store.access && (store.access.perms || []).includes(p));

  const NAV = [
    { path: 'dashboard', label: 'Dashboard', icon: 'grid' },
    { path: 'inventory', label: 'Inventory', icon: 'box' },
    { path: 'products', label: 'Products', icon: 'tag' },
    { path: 'orders', label: 'Orders', icon: 'orders' },
    'sep',
    { path: 'ship', label: 'Packing & shipping', icon: 'ship', perm: 'ship' },
    { path: 'inward', label: 'Inward', icon: 'inward', perm: 'inward' },
    { path: 'scrap', label: 'Scrap', icon: 'scrap', perm: 'scrap' },
    'sep',
    { path: 'history', label: 'History', icon: 'history' },
    { path: 'import', label: 'Import items', icon: 'upload', perm: 'add_items' },
    { path: 'team', label: 'Team', icon: 'users', perm: 'manage_users' },
    'sep',
    { path: 'settings', label: 'Settings', icon: 'settings' },
  ];
  const ROUTE_PERM = { ship: 'ship', inward: 'inward', scrap: 'scrap', import: 'add_items', team: 'manage_users' };
  const ROUTES = {
    dashboard: viewDashboard,
    inventory: viewInventory,
    products: viewProducts,
    orders: viewOrders,
    ship: (v, p, s) => viewBatch(v, p, s, 'ship'),
    inward: (v, p, s) => viewBatch(v, p, s, 'inward'),
    scrap: (v, p, s) => viewBatch(v, p, s, 'scrap'),
    history: viewHistory,
    import: viewImport,
    team: viewTeam,
    settings: viewSettings,
  };

  function parseHash() {
    const h = location.hash.replace(/^#\/?/, '');
    let [path, qs] = h.split('?');
    path = { out: 'ship', in: 'inward' }[path] || path; // old links
    return { path: ROUTES[path] ? path : 'dashboard', params: new URLSearchParams(qs || '') };
  }

  async function route() {
    const { path, params } = parseHash();
    const my = ++routeSeq;
    const isStale = () => my !== routeSeq;
    $$('.nav a').forEach((a) => a.classList.toggle('active', a.dataset.path === path));
    const cur = NAV.find((n) => n.path === path), mc = $('#menu-cur');
    if (mc) mc.textContent = cur ? cur.label : 'Menu';
    const sb = $('.sidebar'); if (sb) sb.classList.remove('open');
    const view = $('#view');
    if (!view) return;
    if (ROUTE_PERM[path] && !can(ROUTE_PERM[path])) {
      view.innerHTML = `<div class="card empty" style="padding:56px 20px"><strong>You don't have access to this page</strong>Ask an admin if you need it.</div>`;
      return;
    }
    await loadAppSettings();
    if (isStale()) return;
    try { await ROUTES[path](view, params, isStale); }
    catch (e) { if (!isStale()) view.innerHTML = `<div class="card empty"><strong>Something went wrong</strong>${esc(e.message)}</div>`; }
  }
  const refresh = () => route();

  function renderShell() {
    const company = CFG.COMPANY_NAME || 'Warehouse';
    root.innerHTML = `
      <div class="app">
        <aside class="sidebar">
          ${CFG.LOGO_URL
            ? `<a href="#/dashboard" class="brand brand-img" title="Go to dashboard"><img src="${esc(CFG.LOGO_URL)}" alt="${esc(company)} – home"><small>APAC Inventory</small></a>`
            : `<a href="#/dashboard" class="brand" title="Go to dashboard"><div class="brand-mark">${LOGO}</div><div>${esc(company)}<small>APAC Inventory</small></div></a>`}
          <button type="button" class="menu-btn" id="menu-btn" aria-label="Menu">${ICON.menu}<span id="menu-cur">Menu</span></button>
          <nav class="nav">
            ${NAV.filter((n) => n === 'sep' || !n.perm || can(n.perm)).filter((n, i, arr) => n !== 'sep' || (arr[i - 1] && arr[i - 1] !== 'sep' && arr[i + 1]))
              .map((n) => n === 'sep' ? '<div class="nav-sep"></div>'
              : `<a href="#/${n.path}" data-path="${n.path}" title="${n.label}">${ICON[n.icon]}<span class="lbl">${n.label}</span></a>`).join('')}
          </nav>
          <div class="sidebar-foot">
            ${store.mode === 'demo' ? `
              <div class="mode-card"><strong>Demo mode</strong>Data is saved in this browser only. Connect Supabase to share it with your team.
                <div class="row-actions"><button class="btn sm" id="demo-sample">Reset sample</button><button class="btn sm" id="demo-empty">Start empty</button></div>
              </div>` : ''}
            ${store.mode === 'view' ? `
              <div class="mode-card view-card"><strong>View-only link</strong>You can look around, but nothing can be changed.
                ${store.expiresAt ? `This link stops working at <b>${esc(fmtTime(store.expiresAt))}</b>.` : ''}
                <div class="row-actions"><button class="btn sm" id="view-close">Close this view</button></div>
              </div>` : ''}
            <div class="user-row"><button class="me-btn" id="me" title="${store.mode === 'view' ? 'View-only link' : 'My account'}"${store.mode === 'view' ? ' disabled' : ''}><span class="me-name">${esc((store.access && store.access.full_name) || user.email)}</span>
                <span class="badge plain role">${esc(store.mode === 'view' ? 'View only' : (store.access && L.ROLES[store.access.role]) || 'No access')}</span></button>
              <button class="icon-btn" id="theme-toggle" title="Switch light / dark"></button>
              ${store.mode === 'live' ? `<button class="icon-btn" id="signout" title="Sign out">${ICON.logout}</button>` : ''}</div>
          </div>
        </aside>
        <main class="main" id="view"></main>
      </div>`;
    if (store.mode !== 'view') $('#me').onclick = openMyAccount;
    const vc = $('#view-close');
    if (vc) vc.onclick = async () => { await store.signOut(); renderViewEnded('You closed this view. The link can\'t be opened again; ask for a new one if you need another look.'); };
    $('#theme-toggle').onclick = () => {
      const next = document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
      try { localStorage.setItem(THEME_KEY, next); } catch (e) {}
      applyTheme(next);
      if (parseHash().path === 'settings') refresh();
    };
    applyTheme(getTheme());
    // Phones: the menu button opens the full menu; picking a page closes it.
    const sb = $('.sidebar');
    $('#menu-btn').onclick = () => sb.classList.toggle('open');
    $$('.nav a, .brand', sb).forEach((a) => a.addEventListener('click', () => sb.classList.remove('open')));
    const so = $('#signout');
    if (so) so.onclick = async () => { await store.signOut(); location.hash = ''; renderLogin(); };
    const ds = $('#demo-sample');
    if (ds) ds.onclick = () => confirmModal('Reset to sample data?', 'This replaces everything in demo mode with the sample items.', 'Reset', 'primary', async () => { store.resetSample(); refresh(); toast('Sample data loaded'); });
    const de = $('#demo-empty');
    if (de) de.onclick = () => confirmModal('Start with an empty inventory?', 'This clears all demo items and history in this browser.', 'Clear everything', 'out-btn', async () => { store.resetEmpty(); refresh(); toast('Inventory cleared'); });
  }

  // A view-only link that has been used, has expired or was revoked.
  function renderViewEnded(message) {
    if (store && store.signOut) store.signOut();
    clearTimeout(viewTimer);
    root.innerHTML = `<div class="login"><div class="card"><h1>View-only link</h1>
      <p>${esc(message)}</p>
      <a class="btn block" href="${esc(location.pathname)}" id="to-sign-in">Go to sign in</a></div></div>`;
  }
  let viewTimer = null;

  function renderNoAccess() {
    root.innerHTML = `<div class="login"><div class="card"><h1>No access yet</h1>
      <p>You're signed in as <b>${esc(user.email)}</b>, but your account isn't active in this app. Ask an admin to add or reactivate you.</p>
      <button class="btn primary block" id="out">Sign out</button></div></div>`;
    $('#out').onclick = async () => { await store.signOut(); renderLogin(); };
  }

  function renderLogin(message) {
    const company = CFG.COMPANY_NAME || 'Warehouse';
    root.innerHTML = `
      <div class="login"><form class="card" id="login" novalidate>
        ${CFG.LOGO_URL ? `<img class="login-logo" src="${esc(CFG.LOGO_URL)}" alt="${esc(company)}">` : `<div class="brand-mark" style="width:38px;height:38px">${LOGO}</div>`}
        <h1>Warehouse inventory</h1><p>Sign in with the account your admin created for you.</p>
        <div class="form-error">${esc(message || '')}</div>
        <div class="field"><label for="em">Email</label><input class="input" id="em" name="email" type="email" autocomplete="username" required></div>
        <div class="field"><label for="pw">Password</label><input class="input" id="pw" name="password" type="password" autocomplete="current-password" required></div>
        <button class="btn primary block" type="submit">Sign in</button>
      </form></div>`;
    const f = $('#login');
    $('#em').focus();
    f.onsubmit = async (e) => {
      e.preventDefault();
      const btn = $('button', f); btn.disabled = true;
      try {
        user = await store.signIn(f.email.value.trim(), f.password.value);
        if (!(store.access && store.access.is_active)) return renderNoAccess();
        renderShell(); route();
      } catch (ex) { $('.form-error', f).textContent = ex.message; btn.disabled = false; }
    };
  }

  // ------------------------------------------------------------ Dashboard
  async function viewDashboard(view, params, isStale) {
    const [stock, today, allOrders] = await Promise.all([
      store.listStock(), store.listMovements({ from: startOfToday() }), store.listOrders(),
    ]);
    if (isStale()) return;
    const active = stock.filter((i) => i.is_active);
    const units = active.reduce((s, i) => s + i.on_hand, 0);
    const low = active.filter((i) => i.status === 'low');
    const out = active.filter((i) => i.status === 'out');
    const sumType = (t) => today.filter((m) => m.type === t).reduce((s, m) => s + Math.abs(m.qty_change), 0);
    const orders = new Set(today.filter((m) => m.type === 'ship').map((m) => m.reference)).size;
    const attention = active.filter((i) => i.status !== 'ok')
      .sort((a, b) => (a.status === b.status ? a.on_hand - b.on_hand : a.status === 'out' ? -1 : 1));
    const atEvents = active.filter((i) => i.out_at_events > 0);
    // Imported orders still waiting to be packed, oldest first (they've waited longest).
    const pending = allOrders.filter((o) => o.progress === 'open' || o.progress === 'partly_packed')
      .sort((a, b) => String(a.order_date || a.created_at).localeCompare(String(b.order_date || b.created_at)));
    const pendingUnits = pending.reduce((s, o) => s + Math.max(0, o.requested - o.shipped), 0);
    const pendingCard = `
        <div class="card">
          <div class="card-head"><h2>Pending orders${pending.length ? ` <span class="badge low" style="margin-left:6px">${fmtN(pending.length)}</span>` : ''}</h2><a href="#/orders">View all</a></div>
          ${pending.length ? `<div class="pending-sum"><span>${fmtN(pendingUnits)} units still to pack${pending.some((o) => o.unmatched_lines) ? ` · <span class="bad">${fmtN(pending.filter((o) => o.unmatched_lines).length)} with SKUs to match</span>` : ''}</span>
            ${can('ship') ? `<a class="btn sm primary" href="#/ship?orders=${pending.slice(0, 50).map((o) => o.id).join(',')}">${ICON.ship}Pack ${pending.length > 50 ? 'oldest 50' : pending.length === 1 ? 'it' : 'all'}</a>` : ''}</div>
            <ul class="list">${pending.slice(0, 7).map((o) => `
            <li class="clickable" data-order-row="${esc(o.id)}">
              <div class="grow"><div class="title"><span class="mono">${esc(o.order_number)}</span>${o.event ? ' · ' + esc(o.event) : ''}</div>
                <div class="sub">${o.order_date ? fmtDay(o.order_date) + ' · ' : ''}${fmtN(o.line_count)} item${o.line_count === 1 ? '' : 's'}${o.unmatched_lines ? ` · <span class="bad">${fmtN(o.unmatched_lines)} to match</span>` : ''}</div></div>
              <div class="num">${fmtN(o.requested - o.shipped)} <span class="sub">to pack</span></div>${progressBadge(o)}
            </li>`).join('')}</ul>`
            : `<div class="empty"><strong>Nothing waiting</strong>${allOrders.length ? 'Every imported order is packed or cancelled.' : 'Import orders from ShipStation on the Orders page.'}</div>`}
        </div>`;

    const actions = (can('inward') ? `<a class="btn" href="#/inward">${ICON.inward}Inward</a>` : '') + (can('ship') ? `<a class="btn primary" href="#/ship">${ICON.ship}Pack & ship</a>` : '');

    if (!active.length) {
      view.innerHTML = pageHead('Dashboard', 'Overview of stock across the warehouse', actions) + `
        <div class="card empty" style="padding:56px 20px">
          <strong>No items yet</strong>Add your items with their day-0 stock to get started.
          ${can('add_items') ? `<div class="row-actions" style="justify-content:center;margin-top:16px">
            <a class="btn" href="#/import">${ICON.upload}Import from spreadsheet</a>
            <a class="btn primary" href="#/inventory?add=1">${ICON.plus}Add an item</a>
          </div>` : ''}
        </div>`;
      return;
    }

    const cats = Object.keys(L.CATEGORIES).map((c) => {
      const its = active.filter((i) => i.category === c);
      return {
        c, items: its.length, units: its.reduce((s, i) => s + i.on_hand, 0),
        flags: its.filter((i) => i.status !== 'ok').length, away: its.reduce((s, i) => s + (i.out_at_events || 0), 0),
      };
    });

    view.innerHTML = pageHead('Dashboard', 'Overview of stock across the warehouse', actions) + `
      <div class="grid kpis">
        <a class="card kpi kpi-link" href="#/inventory" title="See all items"><div class="kpi-label">Items tracked</div><div class="kpi-value">${fmtN(active.length)}</div><div class="kpi-sub">across ${cats.filter((c) => c.items).length} categories</div></a>
        <a class="card kpi kpi-link" href="#/inventory?status=instock" title="See items with stock on hand"><div class="kpi-label">Units in stock</div><div class="kpi-value">${fmtN(units)}</div><div class="kpi-sub">all items combined</div></a>
        <a class="card kpi kpi-link ${low.length ? 'warn' : ''}" href="#/inventory?status=low" title="See low-stock items"><div class="kpi-label">Low stock</div><div class="kpi-value">${fmtN(low.length)}</div><div class="kpi-sub">at or below reorder level</div></a>
        <a class="card kpi kpi-link ${out.length ? 'bad' : ''}" href="#/inventory?status=out" title="See out-of-stock items"><div class="kpi-label">Out of stock</div><div class="kpi-value">${fmtN(out.length)}</div><div class="kpi-sub">items at zero</div></a>
      </div>
      <div class="card today-strip"><span>Today</span>
        <span><b>${fmtN(orders)}</b> orders packed</span>
        <span><b>${fmtN(sumType('ship'))}</b> units shipped</span>
        <span><b>${fmtN(sumType('inward'))}</b> units inward</span>
        <span><b>${fmtN(sumType('scrap'))}</b> units scrapped</span>
      </div>
      <div class="grid cats">
        ${cats.map((c) => `
          <a class="card cat" href="#/inventory?cat=${c.c}">
            <div class="cat-icon">${ICON['cat_' + c.c]}</div>
            <div><div class="cat-name" style="color:var(--text)">${esc(catLabel(c.c))}</div>
            <div class="cat-meta">${fmtN(c.items)} items · ${fmtN(c.units)} units</div>
            ${c.away ? `<div class="cat-meta" style="color:var(--accent-text)">${fmtN(c.away)} out at events</div>` : ''}
            ${c.flags ? `<div class="cat-meta" style="color:var(--low)">${c.flags} need attention</div>` : ''}</div>
          </a>`).join('')}
      </div>
      <div class="grid two">
        ${pendingCard}
        <div class="card">
          <div class="card-head"><h2>Needs attention</h2><a href="#/inventory?status=attention">View all</a></div>
          ${attention.length ? `<ul class="list">${attention.slice(0, 7).map((i) => `
            <li class="clickable" data-item="${esc(i.id)}">
              <div class="grow"><div class="title">${esc(i.name)}</div><div class="sub">${esc(i.sku)} · ${esc(catLabel(i.category))} · reorder at ${fmtN(i.reorder_level)}</div></div>
              <div class="num">${fmtN(i.on_hand)} <span class="sub">${esc(i.unit)}</span></div>${statusBadge(i)}
            </li>`).join('')}</ul>` : '<div class="empty"><strong>All good</strong>Every item is above its reorder level.</div>'}
          ${atEvents.length ? `
          <div class="card-head" style="border-top:1px solid var(--border)"><h2>Out at events</h2><a href="#/inventory?cat=event_supplies">View all</a></div>
          <ul class="list">${atEvents.slice(0, 5).map((i) => `
            <li class="clickable" data-item="${esc(i.id)}">
              <div class="grow"><div class="title">${esc(i.name)}</div><div class="sub">${esc(i.sku)} · ${fmtN(i.on_hand)} in the warehouse</div></div>
              <div class="num">${fmtN(i.out_at_events)} <span class="sub">${esc(i.unit)} out</span></div>
            </li>`).join('')}</ul>` : ''}
        </div>
      </div>`;
    $$('[data-item]', view).forEach((li) => (li.onclick = () => openItem(li.dataset.item)));
    $$('[data-order-row]', view).forEach((li) => (li.onclick = () => openOrder(li.dataset.orderRow)));
  }

  // ------------------------------------------------------------ Inventory
  async function viewInventory(view, params, isStale) {
    const stock = await store.listStock();
    const photos = await store.photoUrls(stock.map((x) => x.photo_path).filter(Boolean));
    if (isStale()) return;
    const f = { q: '', cat: params.get('cat') || '', status: params.get('status') || '', archived: false };

    view.innerHTML = pageHead('Inventory', 'Every item and how many are on hand right now',
      can('add_items') ? `<a class="btn" href="#/import">${ICON.upload}Import</a><button class="btn primary" id="add-item">${ICON.plus}Add item</button>` : '') + `
      <div class="card">
        <div class="toolbar">
          <div class="search">${ICON.search}<input class="input" id="q" placeholder="Search name, code or model…"></div>
          <div class="seg" id="cat">
            <button data-v="">All</button>${Object.entries(L.CATEGORIES).map(([k, v]) => `<button data-v="${k}">${esc(v)}</button>`).join('')}
          </div>
          <select class="select" id="status">
            <option value="">All statuses</option><option value="attention">Needs attention</option>
            <option value="low">Low stock</option><option value="out">Out of stock</option><option value="ok">In stock</option>
            <option value="instock">Has stock on hand</option>
            <option value="away">Out at events</option>
            <option value="onorder">On order</option>
          </select>
          <label class="check"><input type="checkbox" id="arch"> Show archived</label>
          <span class="spacer"></span>
          <span id="count" style="color:var(--text-3);font-size:13px"></span>
          ${store.mode === 'view' ? '' : `<button class="btn sm" id="export">${ICON.download}Export</button>`}
        </div>
        <div class="table-wrap"><table>
          <thead><tr><th>Item</th><th>Category</th><th class="num">On hand</th><th class="num">Reorder at</th><th>Status</th><th>Last activity</th></tr></thead>
          <tbody id="rows"></tbody>
        </table></div>
      </div>`;

    $('#status').value = f.status;
    const filtered = () => {
      const terms = f.q.toLowerCase().split(/\s+/).filter(Boolean);
      return stock.filter((i) => {
        if (!f.archived && !i.is_active) return false;
        if (f.cat && i.category !== f.cat) return false;
        if (f.status === 'attention' && (i.status === 'ok' || !i.is_active)) return false;
        if (['low', 'out', 'ok'].includes(f.status) && i.status !== f.status) return false;
        if (f.status === 'away' && !(i.out_at_events > 0)) return false;
        if (f.status === 'instock' && !(i.on_hand > 0)) return false;
        if (f.status === 'onorder' && !i.on_order) return false;
        const hay = [i.name, i.sku, i.model_number, i.notes, catLabel(i.category)].join(' ').toLowerCase();
        return terms.every((t) => hay.includes(t));
      });
    };
    const draw = () => {
      $$('#cat button').forEach((b) => b.classList.toggle('on', b.dataset.v === f.cat));
      const rows = filtered();
      $('#count').textContent = `${rows.length} item${rows.length === 1 ? '' : 's'}`;
      $('#rows').innerHTML = rows.length ? rows.map((i) => `
        <tr class="clickable" data-id="${esc(i.id)}">
          <td><div class="item-cell">${i.photo_path && photos[i.photo_path] ? `<img class="thumb" src="${esc(photos[i.photo_path])}" alt="" loading="lazy">` : `<span class="thumb thumb-empty">${ICON['cat_' + i.category] || ''}</span>`}
            <div><div class="main-line">${esc(i.name)}</div><div class="sub-line"><span class="mono">${esc(i.sku)}</span>${i.model_number ? ' · ' + esc(i.model_number) : ''}</div></div></div></td>
          <td>${esc(catLabel(i.category))}</td>
          <td class="num"><b>${fmtN(i.on_hand)}</b> <span class="sub-line">${esc(i.unit)}</span>${i.out_at_events ? `<div class="sub-line" style="color:var(--accent-text)">+${fmtN(i.out_at_events)} at events</div>` : ''}</td>
          <td class="num">${fmtN(i.reorder_level)}</td>
          <td>${statusBadge(i)}</td>
          <td style="color:var(--text-3)">${fmtRel(i.last_movement_at)}</td>
        </tr>`).join('') : `<tr><td colspan="6"><div class="empty"><strong>No items found</strong>${stock.length ? 'Try a different search or filter.' : 'Add your first item to get started.'}</div></td></tr>`;
      $$('#rows tr[data-id]').forEach((tr) => (tr.onclick = () => openItem(tr.dataset.id)));
    };

    $('#q').oninput = (e) => { f.q = e.target.value; draw(); };
    $$('#cat button').forEach((b) => (b.onclick = () => { f.cat = b.dataset.v; draw(); }));
    $('#status').onchange = (e) => { f.status = e.target.value; draw(); };
    $('#arch').onchange = (e) => { f.archived = e.target.checked; draw(); };
    if ($('#add-item')) $('#add-item').onclick = () => openItemForm(f.cat);
    if ($('#export')) $('#export').onclick = () => download(`inventory-${new Date().toISOString().slice(0, 10)}.csv`, L.toCSV(filtered(), [
      { label: 'Item code', value: 'sku' }, { label: 'Name', value: 'name' },
      { label: 'Category', value: (i) => catLabel(i.category) }, { label: 'Model number', value: 'model_number' },
      { label: 'Unit', value: 'unit' }, { label: 'On hand', value: 'on_hand' }, { label: 'Out at events', value: 'out_at_events' },
      { label: 'Reorder level', value: 'reorder_level' },
      { label: 'Status', value: (i) => i.is_active ? STATUS_LABEL[i.status] : 'Archived' },
      { label: 'Last activity', value: (i) => i.last_movement_at ? fmtDate(i.last_movement_at) : '' },
    ]));
    draw();
    if (params.get('add') && can('add_items')) { history.replaceState(null, '', '#/inventory'); openItemForm(); }
  }

  // opts.locked: SKU + name come from the product list and can't be edited here.
  // opts.noOpening: hide opening stock (used when setting up a product during Inward).
  function itemFields(i, isNew, opts = {}) {
    i = i || {};
    const opt = (v, l, sel) => `<option value="${esc(v)}" ${sel ? 'selected' : ''}>${esc(l)}</option>`;
    const lock = opts.locked ? 'readonly tabindex="-1" style="background:var(--surface-2)"' : '';
    return `
      <div class="field-row">
        <div class="field"><label>Item code (SKU) ${isNew ? '<span class="req">*</span>' : ''}</label>
          <input class="input mono" name="sku" value="${esc(i.sku)}" ${isNew ? lock : ''} placeholder="e.g. PR-STK-LOGO">
          ${isNew && !opts.locked ? '<span class="hint">A unique code. It can be changed later by people who can edit items.</span>' : ''}
          ${!isNew ? '<span class="hint">Must stay unique. Past entries stay with the item.</span>' : ''}</div>
        <div class="field"><label>Category <span class="req">*</span></label>
          <select class="select" name="category">${!i.category ? '<option value="">Choose…</option>' : ''}${Object.entries(L.CATEGORIES).map(([k, v]) => opt(k, v, i.category === k)).join('')}</select>
          <span class="hint" id="cat-hint">${esc(L.CATEGORY_HINTS[i.category] || 'Which group this item belongs to.')}</span></div>
      </div>
      <div class="field"><label>Item name <span class="req">*</span></label><input class="input" name="name" value="${esc(i.name)}" ${isNew ? lock : ''} placeholder="e.g. MLH logo sticker"></div>
      <div class="field-row">
        <div class="field"><label>Model / size</label><input class="input" name="model_number" value="${esc(i.model_number)}" placeholder="Optional"></div>
        <div class="field"><label>Unit</label><input class="input" name="unit" list="units" value="${esc(i.unit || 'pcs')}">
          <datalist id="units">${L.UNITS.map((u) => `<option value="${u}">`).join('')}</datalist></div>
      </div>
      <div class="field-row">
        ${isNew && !opts.noOpening ? `<div class="field"><label>Opening stock (day 0)</label><input class="input" name="opening_qty" type="number" min="0" step="1" inputmode="numeric" placeholder="0"><span class="hint">How many you have right now.</span></div>` : ''}
        <div class="field"><label>Reorder level</label><input class="input" name="reorder_level" type="number" min="0" step="1" inputmode="numeric" value="${esc(i.reorder_level != null ? i.reorder_level : '')}" placeholder="0"><span class="hint">Flag as low stock at or below this.</span></div>
      </div>
      <div class="field" style="margin-bottom:0"><label>Notes</label><input class="input" name="notes" value="${esc(i.notes)}" placeholder="Optional"></div>`;
  }

  // Show what belongs in the chosen category.
  function wireCategory(form) {
    const cat = $('select[name=category]', form), hint = $('#cat-hint', form);
    if (cat && hint) cat.addEventListener('change', () => { hint.textContent = L.CATEGORY_HINTS[cat.value] || ''; });
  }

  // Products from the list that aren't in inventory yet.
  async function productsNotSetUp() {
    const [products, stock] = await Promise.all([store.listProducts(), store.listStock()]);
    const have = new Set(stock.map((i) => i.sku.toLowerCase()));
    return products.filter((p) => !have.has(p.sku.toLowerCase()));
  }

  // Add an item to inventory. Starts from the product list; the category must be chosen
  // before anything is saved. Resolves with the created item, or null if cancelled.
  // product: a product from the list to set up directly. opts.noOpening: hide opening stock.
  function openItemForm(category, product, opts = {}) {
    return new Promise(async (resolve) => {
      let done = false;
      const finish = (v) => { if (!done) { done = true; resolve(v); } };
      const choices = product ? [] : await productsNotSetUp();
      const fixed = !!product;
      openModal({
        title: product ? 'Set up product' : 'Add item',
        submitLabel: product && opts.noOpening ? 'Set up & continue' : 'Add item',
        body: (product
          ? `<p class="setup-note">Choose a <b>category</b> for <b>${esc(product.name)}</b> before adding stock. You only do this once per product.</p>`
          : `<div class="field"><label>Product <span class="req">*</span></label><div id="prod-pick"></div>
               <span class="hint">Search the product list (${fmtN(choices.length)} not yet in inventory). Not there? <button type="button" class="btn link" id="new-prod">Add a new product</button></span></div>`)
          + `<div id="item-rest" ${product ? '' : 'hidden'}>${itemFields({ ...(product ? { sku: product.sku, name: product.name } : {}), category }, true, { locked: fixed, noOpening: opts.noOpening })}</div>`,
        onCancel: () => finish(null),
        onMount: (form) => {
          wireCategory(form);
          if (product) { const c = $('select[name=category]', form); if (c) c.focus(); return; }
          const rest = $('#item-rest', form);
          const setLocked = (on) => ['sku', 'name'].forEach((n) => {
            const el = $(`input[name=${n}]`, form);
            el.readOnly = on; el.tabIndex = on ? -1 : 0; el.style.background = on ? 'var(--surface-2)' : '';
          });
          mountPicker($('#prod-pick', form), () => choices.map((p) => ({ ...p, on_hand: '', unit: '', _product: p })), null, (p) => {
            if (!p) { rest.hidden = true; return; }
            $('input[name=sku]', form).value = p.sku; $('input[name=name]', form).value = p.name;
            setLocked(true); rest.hidden = false; $('select[name=category]', form).focus();
          });
          $('#new-prod', form).onclick = () => {
            $('#prod-pick', form).closest('.field').hidden = true;
            ['sku', 'name'].forEach((n) => { $(`input[name=${n}]`, form).value = ''; });
            setLocked(false); rest.hidden = false; $('input[name=sku]', form).focus();
          };
        },
        onSubmit: async (fd) => {
          if (!product && $('#item-rest').hidden) throw new Error('Choose a product from the list first.');
          const item = await store.createItem(Object.fromEntries(fd));
          toast(product && opts.noOpening ? `${item.name} is set up` : `Added ${item.name}`);
          finish(item);
          if (!opts.noOpening) refresh(); else if (location.hash.startsWith('#/products')) refresh();
        },
      });
    });
  }

  // ------------------------------------------------------------ Products (the product list)
  async function viewProducts(view, params, isStale) {
    const [products, stock] = await Promise.all([store.listProducts(), store.listStock()]);
    if (isStale()) return;
    const admin = can('manage_products');
    const canSetUp = can('add_items') || can('inward');
    productIndex = new Map(products.map((p) => [p.id, p]));
    const bySku = new Map(stock.map((i) => [i.sku.toLowerCase(), i]));
    // Everyone sees products that are set up in inventory. Admins can also list dormant ones
    // (in the product list but never set up). Dormant products still appear when adding items / inward.
    const dormantCount = products.filter((p) => !bySku.has(p.sku.toLowerCase())).length;
    const wanted = params.get('show');
    const f = { q: '', show: admin && ['new', 'all'].includes(wanted) ? wanted : 'in', cat: L.CATEGORIES[params.get('cat')] ? params.get('cat') : '' };
    // Category filter: only products set up in inventory have a category (dormant ones don't yet).
    const catCount = (k) => products.filter((p) => { const inv = bySku.get(p.sku.toLowerCase()); return inv && inv.category === k; }).length;
    view.innerHTML = pageHead('Products', admin
      ? 'Products set up in inventory. Dormant products are in the product list but have never been set up.'
      : 'Products set up in inventory. To add stock for another product from the list, use Inward.',
      `${admin ? `<button class="btn" id="upload">${ICON.upload}Upload list</button>` : ''}${can('add_products') ? `<button class="btn primary" id="add-prod">${ICON.plus}Add product</button>` : ''}`) + `
      <div class="card">
        <div class="toolbar">
          <div class="search">${ICON.search}<input class="input" id="q" placeholder="Search product name or SKU…"></div>
          <select class="select" id="cat" aria-label="Category" style="width:auto">
            <option value="">All categories</option>
            ${Object.entries(L.CATEGORIES).map(([k, v]) => `<option value="${k}" ${f.cat === k ? 'selected' : ''}>${esc(v)} (${fmtN(catCount(k))})</option>`).join('')}
          </select>
          ${admin ? `<div class="seg" id="show"><button data-v="in">In inventory</button><button data-v="new">Dormant (${fmtN(dormantCount)})</button><button data-v="all">All</button></div>` : ''}
          <span class="spacer"></span><span id="count" style="color:var(--text-3);font-size:13px"></span>
        </div>
        <div class="table-wrap"><table>
          <thead><tr><th>Product</th><th>Status</th><th>Added</th><th></th></tr></thead>
          <tbody id="rows"></tbody>
        </table></div>
      </div>`;
    const draw = () => {
      $$('#show button').forEach((b) => b.classList.toggle('on', b.dataset.v === f.show));
      $('#cat').hidden = f.show === 'new';
      const cat = f.show === 'new' ? '' : f.cat;
      const terms = f.q.toLowerCase().split(/\s+/).filter(Boolean);
      const rows = products.filter((p) => {
        const inv = bySku.get(p.sku.toLowerCase());
        if (f.show === 'new' && inv) return false;
        if (f.show === 'in' && !inv) return false;
        if (cat && (!inv || inv.category !== cat)) return false;
        const hay = (p.name + ' ' + p.sku).toLowerCase();
        return terms.every((t) => hay.includes(t));
      });
      $('#count').textContent = `${fmtN(rows.length)} product${rows.length === 1 ? '' : 's'}`;
      $('#rows').innerHTML = rows.length ? rows.slice(0, 500).map((p) => {
        const inv = bySku.get(p.sku.toLowerCase());
        return `<tr>
          <td class="wrap"><div class="main-line">${inv ? itemLink(inv.id, p.name) : `<a href="#" class="name-link" data-open-product="${esc(p.id)}">${esc(p.name)}</a>`}</div>${p.name !== p.sku ? `<div class="sub-line mono">${esc(p.sku)}</div>` : ''}</td>
          <td>${inv ? `<a href="#" data-open="${esc(inv.id)}"><span class="badge ok">In inventory</span></a> <span class="sub-line">${esc(catLabel(inv.category))} · ${fmtN(inv.on_hand)} ${esc(inv.unit)}</span>` : '<span class="badge plain">Dormant</span>'}</td>
          <td style="color:var(--text-3)">${p.source === 'csv' ? 'Product list' : esc(who(p.created_by_email) || 'Added by hand')}</td>
          <td style="text-align:right"><div class="row-actions" style="justify-content:flex-end">
            ${inv || !canSetUp ? '' : `<button class="btn sm" data-setup="${esc(p.id)}">Set up</button>`}
            ${admin ? `<button class="btn sm danger" data-del="${esc(p.id)}">Remove</button>` : ''}
          </div></td></tr>`;
      }).join('') + (rows.length > 500 ? `<tr><td colspan="4"><div class="empty">Showing the first 500. Search to narrow down.</div></td></tr>` : '')
        : `<tr><td colspan="4"><div class="empty"><strong>No products found</strong>${cat && !f.q ? `Nothing in ${esc(catLabel(cat))} yet. Move items here with Edit → Category.` : f.show === 'in' && !f.q ? 'Nothing is set up in inventory yet. Products get set up the first time stock is added (Add item or Inward).' : 'Try a different search.'}</div></td></tr>`;
      $$('[data-open]').forEach((a) => (a.onclick = (e) => { e.preventDefault(); openItem(a.dataset.open); }));
      $$('[data-setup]').forEach((b) => (b.onclick = async () => {
        const p = products.find((x) => x.id === b.dataset.setup);
        const item = await openItemForm('', p, { noOpening: !can('add_items') });
        if (item) openItem(item.id);
      }));
      $$('[data-del]').forEach((b) => (b.onclick = () => {
        const p = products.find((x) => x.id === b.dataset.del);
        const inv = bySku.get(p.sku.toLowerCase());
        confirmModal(`Remove ${p.name}?`, inv
          ? 'It is removed from the product list only. The item stays in inventory with its stock and history.'
          : 'It will no longer appear when people add items. You can add it back any time.', 'Remove', 'out-btn',
        async () => { await store.removeProduct(p.id); toast('Product removed'); refresh(); });
      }));
    };
    $('#q').oninput = (e) => { f.q = e.target.value; draw(); };
    $('#cat').onchange = (e) => { f.cat = e.target.value; draw(); };
    $$('#show button').forEach((b) => (b.onclick = () => { f.show = b.dataset.v; draw(); }));
    if ($('#add-prod')) $('#add-prod').onclick = () => openModal({
      title: 'Add product', submitLabel: 'Add product',
      body: `<div class="field"><label>Product SKU <span class="req">*</span></label><input class="input mono" name="sku" placeholder="Use the same SKU as the global product list"></div>
        <div class="field" style="margin-bottom:0"><label>Product name</label><input class="input" name="name" placeholder="Defaults to the SKU"></div>`,
      onSubmit: async (fd) => {
        const p = await store.addProduct({ sku: fd.get('sku'), name: fd.get('name') });
        toast(`Added ${p.name} to the product list. It will show here once stock is added for it.`);
        refresh();
      },
    });
    const up = $('#upload');
    if (up) up.onclick = () => openModal({
      title: 'Upload product list', submitLabel: 'Add new products',
      body: `<p class="setup-note">Upload a CSV with <b>Product SKU</b> and <b>Product Name</b> columns (other columns are ignored). New SKUs are added; existing ones are skipped. Nothing is deleted.</p>
        <input type="file" name="file" accept=".csv,text/csv" class="input" style="padding:7px;width:100%">`,
      onSubmit: async (fd) => {
        const file = fd.get('file');
        if (!file || !file.size) throw new Error('Choose a CSV file.');
        const { rows } = L.rowsFromCSV(await file.text());
        if (!rows.length || !('sku' in rows[0])) throw new Error('No "Product SKU" (or "sku") column found.');
        const n = await store.importProducts(rows);
        toast(`Added ${fmtN(n)} new product${n === 1 ? '' : 's'} (${fmtN(rows.length - n)} already listed or blank)`);
        refresh();
      },
    });
    draw();
  }

  // ------------------------------------------------------------ Links, product details, photo viewer
  // Any element with data-open-item / data-open-product opens that item's or product's details.
  let productIndex = new Map();
  document.addEventListener('click', (e) => {
    const it = e.target.closest('[data-open-item]');
    if (it) { e.preventDefault(); e.stopPropagation(); openItem(it.dataset.openItem); return; }
    const pr = e.target.closest('[data-open-product]');
    if (pr) { e.preventDefault(); e.stopPropagation(); openProduct(pr.dataset.openProduct); return; }
    const cp = e.target.closest('[data-copy-addr]');
    if (cp) { e.preventDefault(); e.stopPropagation(); copyText(cp.dataset.copyAddr); return; }
    const od = e.target.closest('[data-open-order]');
    if (od) { e.preventDefault(); e.stopPropagation(); openOrder(od.dataset.openOrder); }
  });
  // On phones tables turn into cards; each number cell gets its column name as a label.
  new MutationObserver(() => $$('.table-wrap table').forEach((t) => {
    const heads = $$('thead th', t).map((th) => th.textContent.trim());
    $$('tbody tr', t).forEach((tr) => Array.from(tr.children).forEach((td, n) => { if (heads[n] && !td.dataset.label) td.dataset.label = heads[n]; }));
  })).observe(root, { childList: true, subtree: true });
  const itemLink = (id, name) => `<a href="#" class="name-link" data-open-item="${esc(id)}">${esc(name)}</a>`;

  // Details for a product from the list that has never been set up (no stock yet).
  function openProduct(id) {
    const p = productIndex.get(id);
    if (!p) return;
    const canSetUp = can('add_items') || can('inward');
    const admin = can('manage_products');
    openModal({
      title: p.name, submitLabel: canSetUp ? 'Set up this product' : 'Close',
      body: `<div class="meta-grid" style="margin-top:0">
          <div><div class="k">SKU</div><div class="v mono">${esc(p.sku)}</div></div>
          <div><div class="k">Status</div><div class="v"><span class="badge plain">Dormant</span></div></div>
          <div><div class="k">Added</div><div class="v">${p.source === 'csv' ? 'Product list' : esc(who(p.created_by_email) || 'By hand')}${p.created_at ? ' · ' + fmtDay(p.created_at) : ''}</div></div>
        </div>
        <p class="setup-note" style="margin:0">This product is in the product list but has no stock yet.
          ${canSetUp ? 'Set it up (choose its category) to start tracking stock and add a photo.' : 'It gets its own details page once someone adds stock for it.'}</p>
        ${admin ? '<div style="margin-top:14px"><button type="button" class="btn sm danger" id="prod-remove">Remove from product list</button></div>' : ''}`,
      onMount: (m) => {
        const r = $('#prod-remove', m);
        if (r) r.onclick = () => {
          $('[data-close]', m).click();
          confirmModal(`Remove ${p.name}?`, 'It will no longer appear when people add items. You can add it back any time.', 'Remove', 'out-btn',
            async () => { await store.removeProduct(p.id); toast('Product removed'); refresh(); });
        };
      },
      onSubmit: async () => {
        if (!canSetUp) return;
        setTimeout(async () => {
          const item = await openItemForm('', p, { noOpening: !can('add_items') });
          if (item) { refresh(); openItem(item.id); }
        }, 0);
      },
    });
  }

  function openLightbox(src, alt) {
    const lb = document.createElement('div');
    lb.className = 'lightbox';
    lb.innerHTML = `<img src="${esc(src)}" alt="${esc(alt)}"><button type="button" class="icon-btn lb-close" aria-label="Close">${ICON.x}</button>`;
    document.body.append(lb);
    const close = () => { lb.remove(); openLayers = openLayers.filter((f) => f !== close); };
    openLayers.push(close);
    lb.onclick = close;
  }

  // ------------------------------------------------------------ Item drawer
  let closeDrawer = null;
  async function openItem(id) {
    const stock = await store.listStock();
    const i = stock.find((x) => x.id === id);
    if (!i) return toast('Item not found', 'error');
    const photo = i.photo_path ? (await store.photoUrls([i.photo_path]))[i.photo_path] : null;
    const canPhoto = can('edit_items');
    if (closeDrawer) closeDrawer();
    const ov = document.createElement('div'); ov.className = 'overlay';
    const d = document.createElement('aside'); d.className = 'drawer';
    const q = encodeURIComponent(i.id);
    d.innerHTML = `
      <div class="drawer-head">
        <div><h2 style="font-size:18px">${esc(i.name)}</h2><div style="color:var(--text-3);font-size:13px"><span class="mono">${esc(i.sku)}</span> · ${esc(catLabel(i.category))}${i.model_number ? ' · ' + esc(i.model_number) : ''}</div></div>
        <button class="icon-btn" data-close aria-label="Close">${ICON.x}</button>
      </div>
      <div class="drawer-body">
        ${photo || canPhoto ? `<div class="photo-box">
          ${photo ? `<img class="item-photo" src="${esc(photo)}" alt="${esc(i.name)}" title="Click to view full size">`
            : `<button type="button" class="photo-empty" id="photo-add">${ICON.camera}<span>Add a photo</span><small>JPG, PNG or WebP</small></button>`}
          ${photo && canPhoto ? `<div class="photo-actions"><button type="button" class="btn sm" id="photo-change">${ICON.camera}Change photo</button><button type="button" class="btn sm danger" id="photo-remove">Remove photo</button></div>` : ''}
          <input type="file" id="photo-file" accept="image/jpeg,image/png,image/webp" hidden>
        </div>` : ''}
        <div class="big-stock"><span class="n">${fmtN(i.on_hand)}</span><span style="color:var(--text-3)">${esc(i.unit)} in the warehouse</span><span style="margin-left:auto">${statusBadge(i)}</span></div>
        ${i.out_at_events ? `<div class="avail" style="margin:-6px 0 16px"><div><div class="label">Out at events</div><div class="val">${fmtN(i.out_at_events)} ${esc(i.unit)}</div></div>
          ${can('inward') ? `<a class="btn sm" href="#/inward?item=${q}&source=${encodeURIComponent(L.EVENT_RETURN)}">Record return</a>` : ''}</div>` : ''}
        ${i.on_order ? `<div class="setup-note on-order-note" style="font-size:13px"><b>On order</b> since ${esc(fmtDay(i.on_order.ordered_at))}, marked by ${esc(i.on_order.ordered_by)}.
            ${i.on_order.overdue ? 'Still not delivered after 3 weeks. ' : ''}It clears itself when stock for this item is inwarded.
            ${can('inward') ? '<button type="button" class="btn sm" id="clear-ordered" style="margin-left:6px">Not on order</button>' : ''}</div>`
          : i.is_active && i.status !== 'ok' && can('inward') ? `<div class="setup-note on-order-note" style="font-size:13px">${i.status === 'out' ? 'Out of stock' : 'Running low'}. Placed an order with the supplier?
            <button type="button" class="btn sm primary" id="mark-ordered" style="margin-left:6px">Mark as ordered</button></div>` : ''}
        <div class="row-actions">
          ${i.is_active && can('ship') ? `<a class="btn primary" href="#/ship?item=${q}">${ICON.ship}Pack & ship</a>` : ''}
          ${i.is_active && can('inward') ? `<a class="btn" href="#/inward?item=${q}">${ICON.inward}Inward</a>` : ''}
          ${i.is_active && can('scrap') ? `<a class="btn" href="#/scrap?item=${q}">${ICON.scrap}Scrap</a>` : ''}
          ${can('edit_items') ? '<button class="btn" id="edit">Edit</button>' : ''}
          ${can('archive_items') ? `<button class="btn ${i.is_active ? 'danger' : ''}" id="arch">${i.is_active ? 'Archive' : 'Restore'}</button>` : ''}
        </div>
        <div class="meta-grid">
          <div><div class="k">Reorder level</div><div class="v">${fmtN(i.reorder_level)} ${esc(i.unit)}</div></div>
          <div><div class="k">Last activity</div><div class="v">${fmtDate(i.last_movement_at)}</div></div>
          <div><div class="k">Added</div><div class="v">${fmtDay(i.created_at)}</div></div>
          <div><div class="k">Notes</div><div class="v">${esc(i.notes || '—')}</div></div>
        </div>
        ${i.is_active && can('adjust') ? `
        <div class="section-title">Correct stock after a physical count</div>
        <form class="inline-form" id="adjust" novalidate>
          <input class="input" name="quantity" type="number" min="0" step="1" inputmode="numeric" placeholder="Counted qty" style="width:130px">
          <input class="input" name="note" placeholder="Note (optional)" style="flex:1;min-width:140px">
          <button class="btn" type="submit">Save count</button>
          <div class="hint" style="width:100%;font-size:12px;color:var(--text-3)">Enter what you actually counted on the shelf. The difference is recorded as an adjustment.</div>
        </form>` : ''}
        <button type="button" class="btn hist-toggle" id="hist-toggle">${ICON.history}Show history</button>
        <div id="hist-box" hidden></div>
      </div>`;
    document.body.append(ov, d);
    const close = () => { ov.remove(); d.remove(); openLayers = openLayers.filter((f) => f !== close); closeDrawer = null; };
    closeDrawer = close;
    openLayers.push(close);
    ov.onclick = close;
    $('[data-close]', d).onclick = close;
    $$('a.btn', d).forEach((a) => a.addEventListener('click', close));
    const mo = $('#mark-ordered', d), co = $('#clear-ordered', d);
    if (mo) mo.onclick = async () => {
      mo.disabled = true;
      try { const r = await store.markOrdered(i.id); toast(r && r.status === 'already' ? `Already on order (marked by ${r.ordered_by})` : 'Marked as ordered'); close(); refresh(); openItem(i.id); }
      catch (e) { mo.disabled = false; toast(e.message, 'error'); }
    };
    if (co) co.onclick = async () => {
      co.disabled = true;
      try { await store.clearOrdered(i.id); toast('No longer on order'); close(); refresh(); openItem(i.id); }
      catch (e) { co.disabled = false; toast(e.message, 'error'); }
    };

    // Stock history is only loaded when someone asks for it.
    const histBtn = $('#hist-toggle', d), histBox = $('#hist-box', d);
    histBtn.onclick = async () => {
      if (!histBox.hidden) { histBox.hidden = true; histBtn.innerHTML = `${ICON.history}Show history`; return; }
      histBtn.disabled = true;
      let moves;
      try { moves = await store.listMovements({ itemId: i.id, limit: 50 }); } catch (e) { histBtn.disabled = false; return toast(e.message, 'error'); }
      histBtn.disabled = false;
      histBox.innerHTML = moves.length ? `<div class="card"><ul class="list">${moves.map((m) => `
          <li><div class="grow"><div class="title" style="font-weight:500">${esc(typeLabel(m.type))}${m.reference ? ` · ${m.order_id ? orderLink(m.order_id, m.reference) : `<span class="mono">${esc(m.reference)}</span>`}` : ''}${m.party ? ' · ' + esc(m.party) : ''}</div>
            <div class="sub">${fmtDate(m.created_at)}${m.reason && m.type !== 'ship' ? ' · ' + esc(m.reason) : ''}${m.note ? ' · ' + esc(m.note) : ''}${m.created_by_email ? ' · ' + esc(who(m.created_by_email)) : ''}</div></div>
            <div class="num">${signed(m.qty_change)}<div class="sub" style="font-weight:400">bal ${fmtN(m.balance_after)}</div></div></li>`).join('')}</ul></div>
          ${moves.length === 50 ? '<div class="sub" style="margin-top:8px;color:var(--text-3);font-size:12px">Showing the latest 50 entries. The History page has everything.</div>' : ''}`
        : '<div class="empty card">No entries yet. Use Inward to add the first stock.</div>';
      histBox.hidden = false;
      histBtn.innerHTML = `${ICON.history}Hide history`;
    };

    const img = $('.item-photo', d);
    if (img) img.onclick = () => openLightbox(photo, i.name);
    const fileIn = $('#photo-file', d);
    const pick = () => fileIn && fileIn.click();
    ['#photo-add', '#photo-change'].forEach((sel) => { const b = $(sel, d); if (b) b.onclick = pick; });
    if (fileIn) fileIn.onchange = async () => {
      const f = fileIn.files[0]; if (!f) return;
      const box = $('.photo-box', d); box.classList.add('busy');
      try { await store.setItemPhoto(i.id, f); toast('Photo saved'); refresh(); openItem(i.id); }
      catch (ex) { toast(ex.message, 'error'); box.classList.remove('busy'); fileIn.value = ''; }
    };
    const rm = $('#photo-remove', d);
    if (rm) rm.onclick = () => confirmModal(`Remove the photo of ${i.name}?`, 'You can add a new one any time.', 'Remove photo', 'out-btn',
      async () => { await store.removeItemPhoto(i.id); toast('Photo removed'); refresh(); openItem(i.id); });

    if ($('#edit', d)) $('#edit', d).onclick = () => openModal({
      title: 'Edit item', body: itemFields(i, false), submitLabel: 'Save changes', onMount: wireCategory,
      onSubmit: async (fd) => {
        const v = Object.fromEntries(fd);
        const newSku = String(v.sku || '').trim();
        const go = async () => { await store.updateItem(i.id, v); toast('Item updated'); refresh(); openItem(i.id); };
        if (newSku && newSku !== i.sku) {
          const clash = stock.find((x) => x.id !== i.id && x.sku.toLowerCase() === newSku.toLowerCase());
          if (clash) throw new Error(`Another item already uses the code "${newSku}" (${clash.name}).`);
          // A new code is a big change: confirm first.
          return confirmModal(`Change the code from ${i.sku} to ${newSku}?`,
            'All past entries stay with this item. Imported orders that use the old code will still match it, and the product list is updated.',
            'Change code', 'primary', go);
        }
        await go();
      },
    });
    if ($('#arch', d)) $('#arch', d).onclick = () => i.is_active
      ? confirmModal(`Archive ${i.name}?`, 'Archived items are hidden from lists and cannot be moved. History is kept and you can restore it any time.', 'Archive', 'out-btn',
        async () => { await store.setItemActive(i.id, false); toast('Item archived'); refresh(); openItem(i.id); })
      : store.setItemActive(i.id, true).then(() => { toast('Item restored'); refresh(); openItem(i.id); }, (e) => toast(e.message, 'error'));

    const adj = $('#adjust', d);
    if (adj) adj.onsubmit = async (e) => {
      e.preventDefault();
      const btn = $('button', adj); btn.disabled = true;
      try {
        const m = await store.recordMovement({ item_id: i.id, type: 'adjust', quantity: adj.quantity.value, note: adj.note.value });
        toast(`Count saved (${m.qty_change > 0 ? '+' : '−'}${Math.abs(m.qty_change)}). Stock is now ${fmtN(m.balance_after)}.`);
        refresh(); openItem(i.id);
      } catch (ex) { toast(ex.message, 'error'); btn.disabled = false; }
    };
  }

  // ------------------------------------------------------------ Item picker
  // `getItems` is a function so each line can hide items already chosen on other lines.
  function mountPicker(host, getItems, initial, onChange) {
    let selected = initial;
    const hay = (i) => [i.name, i.sku, i.model_number, i.category ? catLabel(i.category) : ''].join(' ').toLowerCase();
    function render() {
      if (selected) {
        host.innerHTML = `<div class="picked"><div style="min-width:0"><div class="title">${esc(selected.name)}</div>
          <div class="sub">${selected._product ? 'From the product list' : `<span class="mono">${esc(selected.sku)}</span> · ${esc(catLabel(selected.category))}${selected.model_number ? ' · ' + esc(selected.model_number) : ''}`}</div></div>
          <button type="button" class="btn sm">Change</button></div>`;
        $('button', host).onclick = () => { selected = null; onChange(null); render(); $('input', host).focus(); };
        return;
      }
      host.innerHTML = `<div class="picker"><div class="search">${ICON.search}<input class="input" style="width:100%" placeholder="Search item by name or code…" aria-label="Item"></div><ul class="picker-list" hidden></ul></div>`;
      const input = $('input', host), list = $('ul', host);
      let matches = [], hl = 0;
      const show = () => {
        const terms = input.value.toLowerCase().split(/\s+/).filter(Boolean);
        matches = getItems().filter((i) => terms.every((t) => hay(i).includes(t))).slice(0, 50);
        hl = Math.min(hl, Math.max(matches.length - 1, 0));
        list.innerHTML = matches.length ? matches.map((i, n) => `
          <li data-n="${n}" class="${n === hl ? 'hl' : ''}"><div><div>${esc(i.name)}</div><div class="sub">${i._product ? (i.name !== i.sku ? `<span class="mono">${esc(i.sku)}</span>` : 'From the product list') : `<span class="mono">${esc(i.sku)}</span> · ${esc(catLabel(i.category))}`}</div></div>
          <div class="stock">${i._product ? '<span class="badge plain" style="font-weight:500">Not set up</span>' : `${fmtN(i.on_hand)} <span class="sub">${esc(i.unit)}</span>`}</div></li>`).join('')
          : '<li class="none">No matching items</li>';
        list.hidden = false;
        $$('li[data-n]', list).forEach((li) => li.addEventListener('mousedown', (e) => { e.preventDefault(); pick(matches[+li.dataset.n]); }));
      };
      const pick = (i) => { selected = i; onChange(i); render(); };
      input.onfocus = show;
      input.oninput = () => { hl = 0; show(); };
      input.onblur = () => setTimeout(() => (list.hidden = true), 100);
      input.onkeydown = (e) => {
        if (e.key === 'ArrowDown') { e.preventDefault(); hl = Math.min(hl + 1, matches.length - 1); show(); }
        else if (e.key === 'ArrowUp') { e.preventDefault(); hl = Math.max(hl - 1, 0); show(); }
        else if (e.key === 'Enter') { e.preventDefault(); if (matches[hl]) pick(matches[hl]); }
        else if (e.key === 'Escape') { list.hidden = true; e.stopPropagation(); }
      };
    }
    render();
  }

  // ------------------------------------------------------------ Packing & shipping / Inward / Scrap
  const FLOW = {
    ship: {
      title: 'Packing & shipping', sub: 'Pick material from the shelves for an order. Everything added here is deducted from stock.',
      button: 'Pack & ship', btnClass: 'primary', icon: 'ship', verb: 'packed & shipped', sign: -1,
    },
    inward: {
      title: 'Inward material', sub: 'Material arriving from a purchase order, a return order, or coming back from an event.',
      button: 'Record inward', btnClass: 'in-btn', icon: 'inward', verb: 'received', sign: 1,
    },
    scrap: {
      title: 'Scrap material', sub: 'Write off outdated or damaged material. Scrapping is tracked separately from shipments.',
      button: 'Scrap material', btnClass: 'out-btn', icon: 'scrap', verb: 'scrapped', sign: -1,
    },
  };
  const REF_LABEL = { 'Purchase order': 'PO number', 'Return order': 'Return order number', 'Event return': 'Order / event reference', Other: 'Reference' };

  // Top of the multi-order packing screen: arrows between the orders, and one pick list for all of them.
  function sessionPanel(session, sIdx, orderById, lines, stock, addrs) {
    const go = (n) => `#/ship?orders=${session.join(',')}&i=${n}`;
    const cur = orderById.get(session[sIdx]);
    const stockById = new Map(stock.map((i) => [i.id, i]));
    const pick = new Map();
    for (const l of lines) {
      const o = orderById.get(l.order_id);
      const left = l.quantity - l.shipped;
      if (!o || o.status === 'cancelled' || left <= 0) continue;
      const item = l.item_id && stockById.get(l.item_id);
      const key = item && item.is_active ? item.id : 'x:' + (l.product_id || l.sku.toLowerCase());
      if (!pick.has(key)) pick.set(key, { item: item && item.is_active ? item : null, name: (item && item.name) || l.product_name || l.name || l.sku, sku: item ? item.sku : l.sku, qty: 0, orders: new Set(), why: !item ? (l.product_id ? 'not set up' : 'SKU not matched') : 'archived' });
      const e = pick.get(key); e.qty += left; e.orders.add(o.order_number);
    }
    const ready = [...pick.values()].filter((e) => e.item).sort((a, b) => a.name.localeCompare(b.name));
    const blocked = [...pick.values()].filter((e) => !e.item);
    const units = ready.reduce((s, e) => s + e.qty, 0);
    const short = ready.filter((e) => e.qty > e.item.on_hand).length;
    const stateOf = (o) => (o.progress === 'packed' ? 'done' : o.progress === 'cancelled' ? 'skip' : o.progress === 'partly_packed' ? 'part' : '');
    return `<div class="card pack-session">
        <div class="sess-nav">
          <a class="btn sess-arrow ${sIdx === 0 ? 'off' : ''}" ${sIdx === 0 ? 'aria-disabled="true"' : `href="${go(sIdx - 1)}"`} aria-label="Previous order">${ICON.left}</a>
          <div class="sess-mid">
            <div class="sess-title">Order ${fmtN(sIdx + 1)} of ${fmtN(session.length)}: <a href="#" class="name-link mono" data-open-order="${esc(cur.id)}">${esc(cur.order_number)}</a>${cur.event ? ` <span class="sub">· ${esc(cur.event)}</span>` : ''}</div>
            <div class="sess-dots">${session.map((id, n) => { const o = orderById.get(id); return `<a href="${go(n)}" class="sess-dot ${n === sIdx ? 'on' : ''} ${stateOf(o)}" title="${esc(o.order_number)} · ${esc(L.ORDER_PROGRESS[o.progress])}">${n + 1}</a>`; }).join('')}</div>
          </div>
          <a class="btn sess-arrow ${sIdx === session.length - 1 ? 'off' : ''}" ${sIdx === session.length - 1 ? 'aria-disabled="true"' : `href="${go(sIdx + 1)}"`} aria-label="Next order">${ICON.right}</a>
        </div>
        ${(() => { const b = shipToBlock((addrs || []).find((a) => a.order_id === cur.id), cur); return b ? `<div class="sess-ship">${b}</div>` : ''; })()}
        <details class="picklist" ${ready.length || blocked.length ? 'open' : ''}>
          <summary><b>Pick list</b> for ${fmtN(session.length)} order${session.length === 1 ? '' : 's'}: ${fmtN(ready.length)} item${ready.length === 1 ? '' : 's'}, ${fmtN(units)} units still to pack${short ? ` · <span class="bad">${fmtN(short)} short on stock</span>` : ''}</summary>
          ${ready.length ? `<ul class="list pick-rows">${ready.map((e) => `
            <li class="${e.qty > e.item.on_hand ? 'short' : ''}"><div class="grow"><div class="title">${itemLink(e.item.id, e.name)}</div>
              <div class="sub"><span class="mono">${esc(e.sku)}</span> · ${fmtN(e.orders.size)} order${e.orders.size === 1 ? '' : 's'} · ${fmtN(e.item.on_hand)} ${esc(e.item.unit)} on hand${e.qty > e.item.on_hand ? ` · <span class="bad">short by ${fmtN(e.qty - e.item.on_hand)}</span>` : ''}</div></div>
              <div class="num pick-qty">${fmtN(e.qty)}<div class="sub" style="font-weight:400">${esc(e.item.unit)}</div></div></li>`).join('')}</ul>`
            : '<div class="empty">Nothing left to pick for these orders.</div>'}
          ${blocked.length ? `<div class="setup-note" style="margin:0 16px 16px"><b>Can't pack yet:</b> ${blocked.map((e) => `${esc(e.name)} × ${fmtN(e.qty)} (${e.why})`).join(', ')}. Open the order to match or set them up.</div>` : ''}
        </details>
      </div>`;
  }

  async function viewBatch(view, params, isStale, type) {
    // Packing several orders in a row: #/ship?orders=id1,id2,…&i=<which one>
    const session = type === 'ship' && params.get('orders') ? params.get('orders').split(',').filter(Boolean) : null;
    let sessionAddrs = [];
    const [stock, recent, products, orders, sessionLines] = await Promise.all([
      store.listStock(), store.listMovements({ type, limit: 200 }), type === 'inward' ? store.listProducts() : Promise.resolve([]),
      type === 'ship' ? store.listOrders() : Promise.resolve([]),
      session ? store.listOrderLines(session) : Promise.resolve([]),
      session ? store.listOrderAddresses(session) : Promise.resolve([]),
    ]).then((r) => { sessionAddrs = r.pop(); return r; });
    const orderById = new Map(orders.map((o) => [o.id, o]));
    if (session) for (let n = session.length - 1; n >= 0; n--) if (!orderById.has(session[n])) session.splice(n, 1);
    const sIdx = session && session.length ? Math.min(Math.max(parseInt(params.get('i'), 10) || 0, 0), session.length - 1) : 0;
    const wantOrder = session && session.length ? session[sIdx] : params.get('order');
    const openOrders = orders.filter((o) => o.id === wantOrder || o.progress === 'open' || o.progress === 'partly_packed');
    if (isStale()) return;
    const cfg = FLOW[type];
    const haveSku = new Set(stock.map((i) => i.sku.toLowerCase()));
    let notSetUp = products.filter((p) => !haveSku.has(p.sku.toLowerCase()));
    const active = stock.filter((i) => i.is_active);
    const byId = new Map(active.map((i) => [i.id, i]));
    let lineSeq = 0;
    const lines = []; // { key, item, qty }

    const header = type === 'ship' ? `
        ${orders.length ? `<div class="field" ${session && session.length ? 'hidden' : ''}><label for="order-pick">Order from ShipStation</label>
          <select class="select" id="order-pick"><option value="">None: type the order number below</option>
          ${openOrders.map((o) => `<option value="${esc(o.id)}">${esc(o.order_number)}${o.event ? ' · ' + esc(o.event) : ''} · ${fmtN(o.shipped)}/${fmtN(o.requested)} packed</option>`).join('')}</select></div>
          <div class="setup-note order-note" id="order-note"></div>
          ${session && session.length ? '' : '<div id="ship-to-box"></div>'}` : ''}
        <div class="field-row">
          <div class="field"><label for="ref">Order number <span class="req">*</span></label><input class="input" id="ref" name="reference" placeholder="e.g. ORD-10452"></div>
          <div class="field"><label for="party">Ship to / event</label><input class="input" id="party" name="party" placeholder="e.g. HackIndia Delhi"></div>
        </div>`
      : type === 'inward' ? `
        <div class="field-row">
          <div class="field"><label for="reason">Source <span class="req">*</span></label>
            <select class="select" id="reason" name="reason"><option value="">Choose…</option>${L.INWARD_SOURCES.map((r) => `<option>${esc(r)}</option>`).join('')}</select></div>
          <div class="field"><label for="ref"><span id="ref-label">Reference</span> <span class="req" id="ref-req" hidden>*</span></label><input class="input" id="ref" name="reference" placeholder="e.g. PO-2231"></div>
        </div>
        <div class="field"><label for="party">Supplier / received from</label><input class="input" id="party" name="party" placeholder="Optional"></div>`
      : `
        <div class="field"><label for="reason">Reason <span class="req">*</span></label>
          <select class="select" id="reason" name="reason"><option value="">Choose…</option>${L.SCRAP_REASONS.map((r) => `<option>${esc(r)}</option>`).join('')}</select></div>`;

    // Recent entries of this type, grouped into one row per order / batch.
    const groups = [];
    const seen = new Map();
    for (const m of recent) {
      const key = m.batch_id || 'single-' + m.id;
      if (!seen.has(key)) { const g = { m, lines: 0, units: 0 }; seen.set(key, g); groups.push(g); }
      const g = seen.get(key); g.lines++; g.units += Math.abs(m.qty_change);
    }

    view.innerHTML = pageHead(session && session.length ? `Packing ${fmtN(session.length)} order${session.length === 1 ? '' : 's'}` : cfg.title,
      session && session.length ? 'Pick everything on the list, then pack each order in turn. Use the arrows to move between orders.' : cfg.sub,
      session ? '<a class="btn" href="#/orders">Back to orders</a>' : '') + (session && session.length ? sessionPanel(session, sIdx, orderById, sessionLines, stock, sessionAddrs) : '') + `
      <div class="entry-layout">
        <form class="card card-pad" id="mv" novalidate autocomplete="off">
          <div class="form-error" id="mv-err"></div>
          ${header}
          <div class="section-title" style="margin-top:4px">Items</div>
          <div id="lines" class="lines"></div>
          <button type="button" class="btn sm" id="add-line" style="margin:4px 0 18px">${ICON.plus}Add another item</button>
          <div class="field"><label for="note">Note</label><input class="input" id="note" name="note" placeholder="${type === 'scrap' ? 'What is being scrapped and why' : 'Optional'}"></div>
          <div class="batch-total" id="total"></div>
          <button class="btn block ${cfg.btnClass}" type="submit">${ICON[cfg.icon]}${session && session.length ? (sIdx < session.length - 1 ? 'Pack this order & go to next' : 'Pack this order') : cfg.button}</button>
        </form>
        <div class="card">
          <div class="card-head"><h2>Recent</h2><a href="#/history?type=${type}">View all</a></div>
          ${groups.length ? `<ul class="list">${groups.slice(0, 10).map((g) => `
            <li><div class="grow"><div class="title">${esc(g.m.reference || (g.lines > 1 ? `${g.lines} items` : (g.m.item ? g.m.item.name : '')))}</div>
              <div class="sub">${[g.lines > 1 || g.m.reference ? `${g.lines} item${g.lines > 1 ? 's' : ''}` : '', g.m.party, type !== 'ship' ? g.m.reason : '', fmtRel(g.m.created_at)].filter(Boolean).map(esc).join(' · ')}</div></div>
              <div class="num">${cfg.sign < 0 ? '−' : '+'}${fmtN(g.units)}</div></li>`).join('')}</ul>`
            : '<div class="empty">Nothing recorded yet.</div>'}
        </div>
      </div>`;

    const form = $('#mv'), linesEl = $('#lines'), reasonEl = $('#reason');
    const eventReturn = () => type === 'inward' && reasonEl && reasonEl.value === L.EVENT_RETURN;
    const allowed = (i) => !eventReturn() || i.category === L.RETURNABLE_CATEGORY;

    const updateTotal = () => {
      const filled = lines.filter((l) => l.item);
      const units = filled.reduce((s, l) => s + (parseInt(l.qty, 10) || 0), 0);
      $('#total').innerHTML = filled.length ? `<span>${filled.length} item${filled.length > 1 ? 's' : ''}</span><b>${cfg.sign < 0 ? '−' : '+'}${fmtN(units)} units</b>` : '';
    };
    const lineInfo = (l) => {
      if (!l.item) return '';
      const q = parseInt(l.qty, 10) || 0;
      const after = l.item.on_hand + cfg.sign * q;
      const extra = l.item.out_at_events ? ` · ${fmtN(l.item.out_at_events)} out at events` : '';
      return after < 0
        ? `<span class="bad">Not enough stock: ${fmtN(l.item.on_hand)} ${esc(l.item.unit)} available</span>`
        : `On hand ${fmtN(l.item.on_hand)} → <b>${fmtN(after)}</b> ${esc(l.item.unit)}${extra}`;
    };
    const renderLine = (l) => {
      const row = document.createElement('div');
      row.className = 'line'; row.dataset.key = l.key;
      row.innerHTML = `<div class="line-item"></div>
        <input class="input line-qty" type="number" min="1" step="1" inputmode="numeric" placeholder="Qty" aria-label="Quantity">
        <button type="button" class="icon-btn line-del" title="Remove">${ICON.x}</button>
        <div class="line-info"></div>`;
      linesEl.appendChild(row);
      const info = $('.line-info', row), qty = $('.line-qty', row);
      const refresh = () => { info.innerHTML = lineInfo(l); updateTotal(); };
      const candidates = () => active.filter((i) => allowed(i) && (i === l.item || !lines.some((o) => o.item === i)))
        .concat(type === 'inward' && !eventReturn()
          ? notSetUp.map((p) => ({ id: 'product:' + p.id, name: p.name, sku: p.sku, on_hand: 0, unit: '', _product: p }))
          : []);
      mountPicker($('.line-item', row), candidates, l.item, async (i) => {
        if (i && i._product) {
          // First stock for this product: it must get a category before anything is saved.
          l.item = null;
          const created = await openItemForm('', i._product, { noOpening: true });
          if (created) {
            const item = { ...created, on_hand: 0, out_at_events: 0 };
            active.push(item); byId.set(item.id, item);
            notSetUp = notSetUp.filter((p) => p.id !== i._product.id);
            l.item = item;
          }
          linesEl.innerHTML = ''; lines.forEach(renderLine);
          const q = $(`.line[data-key="${l.key}"] .line-qty`, linesEl); if (q && l.item) q.focus();
          return;
        }
        l.item = i; refresh(); if (i) qty.focus();
      });
      qty.value = l.qty || '';
      qty.oninput = () => { l.qty = qty.value; refresh(); };
      qty.onkeydown = (e) => { if (e.key === 'Enter' && !e.ctrlKey && !e.metaKey) { e.preventDefault(); addLine(); } };
      $('.line-del', row).onclick = () => {
        const idx = lines.indexOf(l); lines.splice(idx, 1); row.remove();
        if (!lines.length) addLine(); updateTotal();
      };
      refresh();
    };
    const addLine = (item) => {
      const l = { key: ++lineSeq, item: item || null, qty: '' };
      lines.push(l); renderLine(l);
      if (!item) { const inp = $(`.line[data-key="${l.key}"] .picker input`, linesEl); if (inp && lines.length > 1) inp.focus(); }
    };
    $('#add-line').onclick = () => addLine();

    if (reasonEl && type === 'inward') {
      reasonEl.onchange = () => {
        const r = reasonEl.value;
        $('#ref-label').textContent = REF_LABEL[r] || 'Reference';
        $('#ref-req').hidden = !L.REF_REQUIRED_SOURCES.includes(r);
        if (eventReturn()) {
          // Drop lines that are not event supplies.
          lines.filter((l) => l.item && !allowed(l.item)).forEach((l) => { l.item = null; });
          linesEl.innerHTML = ''; lines.forEach(renderLine);
        }
      };
      const src = params.get('source');
      if (src && L.INWARD_SOURCES.includes(src)) { reasonEl.value = src; reasonEl.onchange(); }
    }

    addLine(byId.get(params.get('item')) || null);

    // Packing for an imported order: fill in what's still to pack and lock the order number.
    let orderId = null;
    const orderSel = $('#order-pick');
    if (orderSel) {
      const applyOrder = async () => {
        orderId = orderSel.value || null;
        const ref = $('#ref'), party = $('#party'), note = $('#order-note');
        note.innerHTML = '';
        const stb0 = $('#ship-to-box'); if (stb0) stb0.innerHTML = '';
        if (!orderId) { ref.disabled = false; ref.value = ''; return; }
        let detail;
        try { detail = await store.getOrder(orderId); } catch (ex) { toast(ex.message, 'error'); orderSel.value = ''; orderId = null; return; }
        ref.value = detail.order.order_number; ref.disabled = true;
        const stb = $('#ship-to-box'); if (stb) stb.innerHTML = shipToBlock(detail.address, detail.order);
        if (!party.value) party.value = detail.order.event || '';
        lines.length = 0; linesEl.innerHTML = '';
        const blocked = [];
        for (const l of detail.lines) {
          const left = l.quantity - l.shipped;
          if (left <= 0) continue;
          const item = l.item_id && byId.get(l.item_id);
          if (item && !lines.some((x) => x.item === item)) { const ln = { key: ++lineSeq, item, qty: String(left) }; lines.push(ln); renderLine(ln); }
          else if (!item) blocked.push(l);
        }
        if (!lines.length) addLine();
        updateTotal();
        if (blocked.length) {
          note.innerHTML = `<b>Can't pack yet:</b> ${blocked.map((l) => `${esc(l.item_name || l.product_name || l.name || l.sku)} (${l.item_id ? 'archived' : l.product_id ? 'not set up' : 'SKU not matched'})`).join(', ')}.
            <a href="#" data-open-order="${esc(orderId)}">Open the order</a> to fix it.`;
        } else if (!detail.lines.some((l) => l.quantity > l.shipped)) {
          note.innerHTML = 'Everything on this order is already packed. Anything you add now is recorded as extra for this order.';
        }
      };
      orderSel.onchange = applyOrder;
      if (wantOrder) { orderSel.value = wantOrder; if (orderSel.value) await applyOrder(); }
    }

    form.onsubmit = async (e) => {
      e.preventDefault();
      const err = $('#mv-err'); err.textContent = '';
      const fd = new FormData(form);
      const used = lines.filter((l) => l.item || String(l.qty).trim());
      const btn = $('button[type=submit]', form); btn.disabled = true;
      try {
        const reference = orderId ? $('#ref').value : fd.get('reference');
        const created = await store.recordBatch({
          type, reason: fd.get('reason'), reference, party: fd.get('party'), note: fd.get('note'), order_id: orderId,
          lines: used.map((l) => ({ item_id: l.item ? l.item.id : null, quantity: l.qty })),
        });
        const units = created.reduce((s, m) => s + Math.abs(m.qty_change), 0);
        const ref = reference ? `${reference}: ` : '';
        toast(`${ref}${created.length} item${created.length > 1 ? 's' : ''} ${cfg.verb} (${fmtN(units)} units)`);
        if (session && session.length) {
          // Move on to the next order that still has something to pack.
          const next = session.findIndex((id, n) => n > sIdx && ['open', 'partly_packed'].includes(orderById.get(id).progress));
          if (next >= 0) location.hash = `#/ship?orders=${session.join(',')}&i=${next}`;
          else { toast('That was the last order in this list. Check the pick list for anything left.'); refresh(); }
          return;
        }
        if (params.toString()) location.hash = '#/' + type; else refresh();
        if (orderId) openOrder(orderId);
      } catch (ex) {
        err.textContent = ex.message; btn.disabled = false;
        err.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      }
    };
  }

  // ------------------------------------------------------------ Orders (from ShipStation)
  const PROGRESS_BADGE = { open: 'low', partly_packed: 'low', packed: 'ok', cancelled: 'plain', shipped_in_shipstation: 'ok' };
  const progressBadge = (o) => `<span class="badge ${PROGRESS_BADGE[o.progress] || 'plain'}">${esc(L.ORDER_PROGRESS[o.progress] || o.progress)}</span>`;
  // Ship-to block for writing package labels, with a copy button.
  const shipToBlock = (addr, order) => {
    const lines = L.labelLines(addr, order);
    if (!lines.length) return '';
    return `<div class="ship-to"><div class="ship-to-head"><span>Ship to</span>
      <button type="button" class="btn sm" data-copy-addr="${esc(lines.join('\n'))}">${ICON.copy}Copy address</button></div>
      <div class="ship-to-body">${lines.map((l, n) => `<div${n === 0 ? ' class="st-name"' : ''}>${esc(l)}</div>`).join('')}</div></div>`;
  };
  async function copyText(text, done = 'Address copied') {
    try { await navigator.clipboard.writeText(text); }
    catch (e) {
      const t = document.createElement('textarea'); t.value = text; t.style.position = 'fixed'; t.style.opacity = '0';
      document.body.append(t); t.select(); try { document.execCommand('copy'); } catch (x) { /* ignore */ } t.remove();
    }
    toast(done);
  }
  const orderLink = (id, num) => `<a href="#" class="name-link mono" data-open-order="${esc(id)}">${esc(num)}</a>`;
  const OHQ_EVENT_URL = (id) => `https://organize.mlh.com/events/${encodeURIComponent(id)}`;
  // Hack Day pack orders: the event date from OHQ, whether it moved since the order was placed,
  // and whether the event has been cancelled in OHQ (so nobody packs for an event that is off).
  const CANCELLED_BADGE = '<span class="badge out">Event cancelled</span>';
  const eventAttention = (o) => o.event_date_changed || o.event_cancelled;
  // Ship-by date: shipLeadDays (app_settings.ship_lead_days, 10) before the event, the same rule as the Slack alert.
  let shipLeadDays = L.DEFAULT_SHIP_LEAD_DAYS;
  const todayLocal = () => new Date().toLocaleDateString('en-CA');   // YYYY-MM-DD in this device's time zone
  const SHIP_NOW_BADGE = '<span class="badge out">Ship now</span>';
  const eventDateLine = (o) => {
    if (!o.ohq_event_id) return '';
    if (!o.event_date) return `<div class="sub-line">${o.event_cancelled ? CANCELLED_BADGE : 'Event date not in OHQ'}</div>`;
    const by = L.shipByDate(o.event_date, shipLeadDays);
    const shipNow = L.needsShipping(o, todayLocal(), shipLeadDays);
    return `<div class="sub-line">Event ${fmtDay(o.event_date)}${o.event_cancelled ? ` ${CANCELLED_BADGE}` : ''}${o.event_date_changed ? ` <span class="badge low">Moved</span> <span>was ${fmtDay(o.original_event_date)}</span>` : ''}</div>`
      + (o.event_cancelled || !by || o.progress === 'packed' || o.status !== 'open' ? '' : `<div class="sub-line">Ship by ${fmtDay(by)}${shipNow ? ` ${SHIP_NOW_BADGE}` : ''}</div>`);
  };

  async function viewOrders(view, params, isStale) {
    const [orders, addrs, settings, lastRun] = await Promise.all([store.listOrders(), can('ship') ? store.listOrderAddresses(null) : Promise.resolve([]),
      store.getSettings().catch(() => ({})), store.lastSyncRun().catch(() => null)]);
    if (isStale()) return;
    if (Number.isInteger(Number(settings.ship_lead_days))) shipLeadDays = Number(settings.ship_lead_days);
    const addrBy = new Map(addrs.map((a) => [a.order_id, a]));
    const canShip = can('ship'), admin = can('manage_users'); // deleting orders is admin-only
    const canSelect = canShip || admin;
    const f = { q: params.get('q') || '', show: ['packed', 'cancelled', 'all', 'moved', 'shipnow'].includes(params.get('show')) ? params.get('show') : 'topack' };
    const isOpen = (o) => o.progress === 'open' || o.progress === 'partly_packed';
    const toPack = orders.filter(isOpen).length;
    const moved = orders.filter((o) => isOpen(o) && eventAttention(o)).length;
    const shipNow = orders.filter((o) => L.needsShipping(o, todayLocal(), shipLeadDays)).length;
    const byId = new Map(orders.map((o) => [o.id, o]));
    const selected = new Set();
    let shown = [];
    view.innerHTML = pageHead('Orders', 'Orders imported from ShipStation. Pack against an order to record exactly which stock went to it.',
      canShip ? `${store.mode === 'live' ? `<button class="btn" id="ss-sync">${ICON.download}Sync from ShipStation</button>` : ''}<button class="btn primary" id="imp">${ICON.upload}Import orders</button>` : '') + `
      ${lastRun ? `<p class="sync-note">${lastRun.ok === false
        ? `${ICON.alert || ''}The last automatic ShipStation sync (${esc(fmtDate(lastRun.started_at))}) had a problem: ${esc(lastRun.error || 'unknown error')}`
        : `Synced from ShipStation automatically every 6 hours · last ${esc(fmtDate(lastRun.finished_at || lastRun.started_at))} · orders should ship ${fmtN(shipLeadDays)} days before the event`}</p>` : ''}
      <div class="card">
        <div class="toolbar">
          <div class="search">${ICON.search}<input class="input" id="q" placeholder="Search order, event, name or city…"></div>
          <div class="seg" id="show"><button data-v="topack">To pack (${fmtN(toPack)})</button><button data-v="packed">Packed or shipped</button><button data-v="cancelled">Cancelled</button><button data-v="all">All</button>${shipNow ? `<button data-v="shipnow">Ship now (${fmtN(shipNow)})</button>` : ''}${moved ? `<button data-v="moved">Event moved or cancelled (${fmtN(moved)})</button>` : ''}</div>
          <span class="spacer"></span><span id="count" style="color:var(--text-3);font-size:13px"></span>
        </div>
        ${canSelect ? `<div class="bulk-bar" id="bulk" hidden>
          <label class="check"><input type="checkbox" id="sel-all"> <span id="sel-count"></span></label>
          <span class="spacer"></span>
          ${canShip ? `<button class="btn sm primary" id="bulk-pack">${ICON.ship}Pack selected</button>` : ''}
          ${admin ? '<button class="btn sm danger" id="bulk-del">Delete</button>' : ''}
          <button class="btn sm" id="bulk-clear">Clear</button>
        </div>` : ''}
        <div class="table-wrap"><table class="orders-table">
          <thead><tr>${canSelect ? '<th class="cb"><input type="checkbox" id="sel-head" aria-label="Select all"></th>' : ''}<th>Order</th><th>Date</th><th>Ship to</th><th class="num">Packed</th><th>Status</th></tr></thead>
          <tbody id="rows"></tbody>
        </table></div>
      </div>`;
    $('#q').value = f.q;
    const cols = canSelect ? 6 : 5;

    // Selection bar: what's ticked and what can be done with it.
    const syncBulk = () => {
      if (!canSelect) return;
      const n = selected.size, packable = [...selected].filter((id) => isOpen(byId.get(id))).length;
      $('#bulk').hidden = n === 0;
      $('#sel-count').textContent = n ? `${fmtN(n)} selected` : '';
      const all = shown.length > 0 && shown.every((o) => selected.has(o.id));
      $('#sel-all').checked = all; $('#sel-head').checked = all;
      $('#sel-head').indeterminate = n > 0 && !all;
      const bp = $('#bulk-pack');
      if (bp) { bp.disabled = !packable; bp.innerHTML = `${ICON.ship}Pack ${packable && packable !== n ? `${fmtN(packable)} of ${fmtN(n)}` : 'selected'}`; }
      $$('#rows tr[data-order]').forEach((tr) => tr.classList.toggle('selected', selected.has(tr.dataset.order)));
    };
    const toggleAll = (on) => { shown.forEach((o) => (on ? selected.add(o.id) : selected.delete(o.id))); $$('#rows .row-cb').forEach((c) => (c.checked = on)); syncBulk(); };

    const draw = () => {
      $$('#show button').forEach((b) => b.classList.toggle('on', b.dataset.v === f.show));
      const terms = f.q.toLowerCase().split(/\s+/).filter(Boolean);
      shown = orders.filter((o) => {
        if (f.show === 'topack' && !isOpen(o)) return false;
        if (f.show === 'packed' && o.progress !== 'packed' && o.progress !== 'shipped_in_shipstation') return false;
        if (f.show === 'cancelled' && o.progress !== 'cancelled') return false;
        if (f.show === 'moved' && !(isOpen(o) && eventAttention(o))) return false;
        if (f.show === 'shipnow' && !L.needsShipping(o, todayLocal(), shipLeadDays)) return false;
        const a = addrBy.get(o.id) || {};
        const hay = [o.order_number, o.event, o.country, a.name, a.city, a.postal_code].join(' ').toLowerCase();
        return terms.every((t) => hay.includes(t));
      }).slice(0, 500);
      // Only orders you can see stay selected, so nothing hidden is deleted or packed by surprise.
      const visible = new Set(shown.map((o) => o.id));
      [...selected].forEach((id) => { if (!visible.has(id)) selected.delete(id); });
      $('#count').textContent = `${fmtN(shown.length)} order${shown.length === 1 ? '' : 's'}`;
      $('#rows').innerHTML = shown.length ? shown.map((o) => `
        <tr class="clickable" data-order="${esc(o.id)}">
          ${canSelect ? `<td class="cb"><input type="checkbox" class="row-cb" data-id="${esc(o.id)}" ${selected.has(o.id) ? 'checked' : ''} aria-label="Select ${esc(o.order_number)}"></td>` : ''}
          <td><div class="main-line">${orderLink(o.id, o.order_number)}</div><div class="sub-line">${fmtN(o.line_count)} item${o.line_count === 1 ? '' : 's'}${o.unmatched_lines ? ` · <span class="bad">${fmtN(o.unmatched_lines)} to match</span>` : ''}</div></td>
          <td>${o.order_date ? fmtDay(o.order_date) : '—'}${eventDateLine(o)}</td>
          <td class="wrap"><div>${esc(o.event || (addrBy.get(o.id) || {}).name || '—')}</div>${addrBy.get(o.id) ? `<div class="sub-line">${esc([o.event ? addrBy.get(o.id).name : '', addrBy.get(o.id).city].filter(Boolean).join(' · '))}</div>` : ''}</td>
          <td class="num">${fmtN(o.shipped)} <span class="sub-line" style="display:inline">/ ${fmtN(o.requested)}</span></td>
          <td>${progressBadge(o)}</td></tr>`).join('') + (orders.length > 500 && shown.length === 500 ? `<tr><td colspan="${cols}"><div class="empty">Showing the first 500. Search to narrow down.</div></td></tr>` : '')
        : `<tr><td colspan="${cols}"><div class="empty"><strong>${orders.length ? 'No orders here' : 'No orders yet'}</strong>${orders.length ? 'Try a different filter or search.' : (canShip ? 'Export orders from ShipStation as CSV and use Import orders.' : 'Orders appear here once someone imports them from ShipStation.')}</div></td></tr>`;
      $$('tr[data-order]').forEach((tr) => (tr.onclick = (e) => { if (!e.target.closest('.cb')) openOrder(tr.dataset.order); }));
      $$('#rows td.cb').forEach((td) => (td.onclick = (e) => { if (e.target.tagName !== 'INPUT') { const c = $('input', td); c.checked = !c.checked; c.onchange(); } }));
      $$('#rows .row-cb').forEach((c) => (c.onchange = () => { c.checked ? selected.add(c.dataset.id) : selected.delete(c.dataset.id); syncBulk(); }));
      syncBulk();
    };
    $('#q').oninput = (e) => { f.q = e.target.value; draw(); };
    $$('#show button').forEach((b) => (b.onclick = () => { f.show = b.dataset.v; draw(); }));
    if ($('#imp')) $('#imp').onclick = openOrderImport;
    if ($('#ss-sync')) $('#ss-sync').onclick = openShipStationSync;
    if (canSelect) {
      $('#sel-head').onchange = (e) => toggleAll(e.target.checked);
      $('#sel-all').onchange = (e) => toggleAll(e.target.checked);
      $('#bulk-clear').onclick = () => { selected.clear(); $$('#rows .row-cb').forEach((c) => (c.checked = false)); syncBulk(); };
      const bp = $('#bulk-pack');
      if (bp) bp.onclick = () => {
        const ids = shown.filter((o) => selected.has(o.id) && isOpen(o)).map((o) => o.id);
        if (ids.length) location.hash = `#/ship?orders=${ids.join(',')}`;
      };
      const bd = $('#bulk-del');
      if (bd) bd.onclick = () => {
        const list = shown.filter((o) => selected.has(o.id));
        const packed = list.filter((o) => o.shipped !== 0 || o.last_shipped_at).length;
        confirmModal(`Delete ${fmtN(list.length)} order${list.length === 1 ? '' : 's'}?`,
          `Use this for orders imported by mistake. Importing the file again brings them back.${packed ? ` ${fmtN(packed)} already ha${packed === 1 ? 's' : 've'} stock packed and will be kept (cancel those instead).` : ''}`,
          'Delete', 'out-btn', async () => {
            let ok = 0, kept = 0;
            for (const o of list) { try { await store.deleteOrder(o.id); ok++; } catch (e) { kept++; } }
            toast(`${fmtN(ok)} order${ok === 1 ? '' : 's'} deleted${kept ? `, ${fmtN(kept)} kept because stock was already packed` : ''}`);
            refresh();
          });
      };
    }
    draw();
    if (params.get('open')) openOrder(params.get('open'));
  }

  function openOrderImport() {
    let table = null;
    const fieldSel = (fd, headers, map) => `<div class="field"><label>${esc(fd.label)}${fd.required ? ' <span class="req">*</span>' : ''}</label>
      <select class="select" data-f="${fd.key}"><option value="-1">${fd.required ? 'Choose a column…' : '— Not in the file —'}</option>
      ${headers.map((h, i) => `<option value="${i}" ${map[fd.key] === i ? 'selected' : ''}>${esc(h || `Column ${i + 1}`)}</option>`).join('')}</select></div>`;
    openModal({
      title: 'Import orders from ShipStation', submitLabel: 'Import orders',
      body: `<p class="setup-note">In ShipStation, export orders as a CSV with one row per item. Orders already imported aren't duplicated: uploading the file again only fills in missing ship-to details.
        Ship-to name, address and phone are kept for writing package labels, and only people who pack orders can see them.</p>
        <input type="file" id="imp-file" accept=".csv,text/csv" class="input" style="padding:7px;width:100%">
        <div id="imp-map"></div>`,
      onMount: (m) => {
        const host = $('#imp-map', m);
        const current = () => {
          const map = {};
          $$('select[data-f]', host).forEach((s) => (map[s.dataset.f] = +s.value));
          return map;
        };
        const countriesFor = (choice) => (choice === '__india' ? L.INDIA : choice === '' ? [] : [choice]);
        const preview = () => {
          const map = current(), cs = $('#imp-country', host);
          const { rows, otherCountry } = L.orderRowsFromTable(table, map, { countries: cs ? countriesFor(cs.value) : [] });
          const n = new Set(rows.map((r) => r.order_number.toLowerCase())).size;
          $('#imp-preview', host).innerHTML = `<b>${fmtN(n)}</b> order${n === 1 ? '' : 's'}, <b>${fmtN(rows.length)}</b> item line${rows.length === 1 ? '' : 's'} will be read${otherCountry ? ` · ${fmtN(otherCountry)} line${otherCountry === 1 ? '' : 's'} for other countries skipped` : ''}.`;
        };
        const render = (map) => {
          const headers = table[0];
          let country = '';
          if (map.country >= 0) {
            const counts = new Map();
            table.slice(1).forEach((r) => { const v = (r[map.country] || '').trim(); if (v) counts.set(v, (counts.get(v) || 0) + 1); });
            const values = [...counts.entries()].sort((a, b) => b[1] - a[1]);
            const hasIndia = values.some(([v]) => L.INDIA.includes(v.toLowerCase()));
            country = `<div class="field"><label for="imp-country">Which orders?</label><select class="select" id="imp-country">
              ${hasIndia ? '<option value="__india" selected>India only</option>' : ''}<option value="">All countries</option>
              ${values.filter(([v]) => !L.INDIA.includes(v.toLowerCase())).map(([v, c]) => `<option value="${esc(v)}">${esc(v)} only (${fmtN(c)} lines)</option>`).join('')}</select></div>`;
          }
          host.innerHTML = `<div class="section-title" style="margin-top:16px">Columns in your file</div>
            <div class="map-grid">${L.ORDER_FIELDS.filter((fd) => !fd.group).map((fd) => fieldSel(fd, headers, map)).join('')}</div>
            <div class="section-title">Ship-to details (for labels)</div>
            <div class="map-grid">${L.ORDER_FIELDS.filter((fd) => fd.group === 'ship').map((fd) => fieldSel(fd, headers, map)).join('')}</div>
            ${country}<div class="setup-note" id="imp-preview" style="margin:0"></div>`;
          $$('select[data-f]', host).forEach((s) => (s.onchange = () => render(current())));
          const cs = $('#imp-country', host); if (cs) cs.onchange = preview;
          preview();
        };
        $('#imp-file', m).onchange = async (e) => {
          const file = e.target.files[0];
          host.innerHTML = ''; table = null;
          if (!file) return;
          const t = L.parseCSV(await file.text());
          if (t.length < 2) { host.innerHTML = '<div class="form-error" style="margin-top:12px">This file has no rows.</div>'; return; }
          table = t;
          render(L.guessOrderColumns(t[0]));
        };
      },
      onSubmit: async (fd, m) => {
        if (!table) throw new Error('Choose the CSV file exported from ShipStation.');
        const map = {};
        $$('select[data-f]', m).forEach((s) => (map[s.dataset.f] = +s.value));
        const missing = L.ORDER_FIELDS.filter((x) => x.required && map[x.key] < 0).map((x) => x.label);
        if (missing.length) throw new Error(`Choose the column for: ${missing.join(', ')}.`);
        const cs = $('#imp-country', m);
        const countries = cs ? (cs.value === '__india' ? L.INDIA : cs.value ? [cs.value] : []) : [];
        const { rows } = L.orderRowsFromTable(table, map, { countries });
        if (!rows.length) throw new Error('There are no order lines to import with these choices.');
        const r = await store.importOrders(rows);
        const addrNote = r.addresses ? ` Ship-to details saved for ${fmtN(r.addresses)} order${r.addresses === 1 ? '' : 's'}.` : '';
        toast(r.added
          ? `Imported ${fmtN(r.added)} order${r.added === 1 ? '' : 's'} (${fmtN(r.lines)} item lines)${r.skipped ? `. ${fmtN(r.skipped)} already imported.` : '.'}${addrNote}`
          : `No new orders: all ${fmtN(r.skipped)} were already imported.${addrNote}`);
        if (parseHash().path === 'orders') refresh(); else location.hash = '#/orders';
      },
    });
  }

  // Pull open orders straight from ShipStation (server function) and check Hack Day event dates in OHQ.
  function openShipStationSync() {
    const admin = can('manage_users');
    openModal({
      title: 'Sync from ShipStation', submitLabel: 'Sync',
      body: `<p class="setup-note">Brings in orders that are awaiting shipment or on hold in ShipStation, the same way as a CSV import:
        orders already here aren't duplicated, and ship-to details are refreshed. For Hack Day event packs, the event date
        the order was placed for (from its internal note) is compared with the event's current date in OHQ.</p>
        <div class="field"><label for="ss-what">What to do</label><select class="select" id="ss-what" name="what">
          <option value="import">Import orders and check event dates</option>
          <option value="check_dates">Only re-check event dates</option>
          ${admin ? '<option value="note_changes">Preview event-date notes for ShipStation (admins)</option>' : ''}
        </select></div>
        <label class="check" id="ss-india-row"><input type="checkbox" id="ss-india" name="india" checked> India only</label>`,
      onMount: (m) => {
        const what = $('#ss-what', m);
        what.onchange = () => ($('#ss-india-row', m).hidden = what.value !== 'import');
      },
      onSubmit: async (fd) => {
        const what = fd.get('what');
        if (what === 'note_changes') {
          const r = await store.shipstation({ action: 'note_changes' });
          setTimeout(() => openDateNotes(r), 0);
          return;
        }
        if (what === 'check_dates') {
          const r = await store.shipstation({ action: 'check_dates' });
          const off = (r.cancelled || []).length;
          toast(`Checked ${fmtN(r.checked)} event${r.checked === 1 ? '' : 's'} in OHQ: ${r.changed.length ? `${fmtN(r.changed.length)} moved` : 'none moved'}${off ? `, ${fmtN(off)} cancelled` : ''}${r.failed ? `, ${fmtN(r.failed)} couldn't be checked` : ''}.`);
        } else {
          const r = await store.shipstation({ action: 'import', countries: fd.get('india') ? ['IN'] : [] });
          const movedNow = r.event_dates.changed.length, offNow = (r.event_dates.cancelled || []).length;
          toast(`${r.added ? `Imported ${fmtN(r.added)} new order${r.added === 1 ? '' : 's'}` : 'No new orders'}${r.skipped ? `, ${fmtN(r.skipped)} already here` : ''}.`
            + `${r.event_dates.checked ? ` Event dates checked for ${fmtN(r.event_dates.checked)}${movedNow || offNow ? `: ${[movedNow ? `${fmtN(movedNow)} moved` : '', offNow ? `${fmtN(offNow)} cancelled` : ''].filter(Boolean).join(', ')}` : ''}.` : ''}`
            + `${r.lines_without_sku ? ` ${fmtN(r.lines_without_sku)} item line${r.lines_without_sku === 1 ? '' : 's'} had no SKU and were left out.` : ''}`);
        }
        if (parseHash().path === 'orders') refresh(); else location.hash = '#/orders';
      },
    });
  }

  // Admins: which ShipStation orders would get an "Event date updated to …" note, then write them.
  function openDateNotes(r) {
    const LABEL = { would_write: 'Will add note', would_clear: 'Will remove our note', written: 'Note added', cleared: 'Note removed',
      blocked: 'All 3 custom fields in use', not_editable: 'No longer open', write_limit: 'Next run', time_limit: 'Next run', failed: 'Failed' };
    const field = (f) => (f ? `Custom Field ${f.slice(-1)}` : '');
    const pending = r.results.filter((x) => x.outcome === 'would_write' || x.outcome === 'would_clear').length;
    openModal({
      title: r.apply ? 'Event-date notes written' : 'Event-date notes for ShipStation', submitLabel: r.apply || !pending ? 'Done' : `Write ${fmtN(pending)} to ShipStation`,
      body: `<p class="setup-note">${r.apply ? 'ShipStation was updated as below.' : `Of ${fmtN(r.open_pack_orders)} open Hack Day pack orders, these need a note. Nothing has been written yet.`}
        The note goes in the first empty custom field (1, then 2, then 3) and never replaces other text.</p>
        ${r.results.length ? `<div class="card"><ul class="list">${r.results.map((x) => `
          <li><div class="grow"><div class="title mono" style="font-weight:500">${esc(x.order_number)}</div>
            <div class="sub">${x.original_event_date ? `${fmtDay(x.original_event_date)} → ` : ''}${x.event_date ? fmtDay(x.event_date) : '—'}${x.value ? ` · ${esc(field(x.field))}: “${esc(x.value)}”` : ''}${x.detail && x.outcome === 'failed' ? ` · ${esc(x.detail)}` : ''}</div></div>
            <div><span class="badge ${x.outcome === 'failed' || x.outcome === 'blocked' ? 'out' : x.outcome.startsWith('would') ? 'low' : 'ok'}">${esc(LABEL[x.outcome] || x.outcome)}</span></div></li>`).join('')}</ul></div>`
          : '<div class="empty card">No open Hack Day pack order needs a note.</div>'}
        ${r.results.some((x) => x.outcome === 'write_limit' || x.outcome === 'time_limit') ? '<p class="setup-note">ShipStation is updated a few orders at a time (it allows 40 requests a minute, shared with Zoho). Run it again for the ones marked “Next run”.</p>' : ''}`,
      onSubmit: async () => {
        if (r.apply || !pending) return;
        const done = await store.shipstation({ action: 'note_changes', apply: true });
        setTimeout(() => openDateNotes(done), 0);
      },
    });
  }

  // Order details: what was asked for vs. what was packed, and the stock entries behind it.
  async function openOrder(id) {
    let data;
    try { data = await store.getOrder(id); } catch (e) { return toast(e.message, 'error'); }
    const { order: o, lines, movements, address } = data;
    const canShip = can('ship'), admin = can('manage_users'); // deleting orders is admin-only
    const reversed = new Set(movements.filter((m) => m.reverses_id).map((m) => m.reverses_id));
    lines.forEach((l) => { if (l.product_id && !l.item_id) productIndex.set(l.product_id, { id: l.product_id, sku: l.matched_sku || l.sku, name: l.product_name, source: 'csv' }); });
    const lineState = (l) => {
      if (!l.item_id && !l.product_id) return '<span class="badge out">Not matched</span>';
      if (!l.item_id) return '<span class="badge plain">Not set up</span>';
      if (l.shipped >= l.quantity) return '<span class="badge ok">Packed</span>';
      return l.shipped ? '<span class="badge low">Partly packed</span>' : '';
    };
    const lineName = (l) => l.item_id ? itemLink(l.item_id, l.item_name)
      : l.product_id ? `<a href="#" class="name-link" data-open-product="${esc(l.product_id)}">${esc(l.product_name)}</a>`
      : `<span>${esc(l.name || l.sku)}</span>`;
    const packable = o.progress === 'open' || o.progress === 'partly_packed';
    if (closeDrawer) closeDrawer();
    const ov = document.createElement('div'); ov.className = 'overlay';
    const d = document.createElement('aside'); d.className = 'drawer';
    d.innerHTML = `
      <div class="drawer-head">
        <div><h2 style="font-size:18px">Order <span class="mono">${esc(o.order_number)}</span></h2>
          <div style="color:var(--text-3);font-size:13px">${[o.event, o.order_date ? fmtDay(o.order_date) : '', o.country].filter(Boolean).map(esc).join(' · ') || 'Imported from ShipStation'}</div></div>
        <button class="icon-btn" data-close aria-label="Close">${ICON.x}</button>
      </div>
      <div class="drawer-body">
        ${o.ohq_event_id ? `<div class="setup-note" style="font-size:13px">${o.event_cancelled ? `${CANCELLED_BADGE} <b>This event is cancelled in OHQ.</b> Check with the event team before packing. ` : ''}<b>Event date:</b> ${o.event_date ? fmtDay(o.event_date) : 'not in OHQ'}${o.event_date_changed ? ` <span class="badge low">Moved</span> The order was placed for ${fmtDay(o.original_event_date)}.` : o.original_event_date && o.event_date ? ' (unchanged since the order was placed)' : ''}
          · <a href="${OHQ_EVENT_URL(o.ohq_event_id)}" target="_blank" rel="noopener">Open in OHQ</a>${o.event_checked_at ? ` · checked ${fmtDate(o.event_checked_at)}` : ''}</div>` : ''}
        ${shipToBlock(address, o) || (canShip ? '<div class="setup-note" style="font-size:13px">No ship-to details for this order. Upload the ShipStation file again on the Orders page to add them.</div>' : '')}
        <div class="big-stock"><span class="n">${fmtN(o.shipped)}</span><span style="color:var(--text-3)">of ${fmtN(o.requested)} units packed</span><span style="margin-left:auto">${progressBadge(o)}</span></div>
        <div class="row-actions">
          ${canShip && packable ? `<a class="btn primary" href="#/ship?order=${encodeURIComponent(o.id)}">${ICON.ship}Pack this order</a>` : ''}
          ${canShip && o.status === 'open' ? '<button class="btn" id="ord-cancel">Cancel order</button>' : ''}
          ${canShip && o.status === 'cancelled' ? '<button class="btn" id="ord-reopen">Reopen order</button>' : ''}
          ${admin && !movements.length ? '<button class="btn danger" id="ord-del">Delete</button>' : ''}
        </div>
        ${o.unmatched_lines ? `<div class="setup-note" style="margin-bottom:14px">${fmtN(o.unmatched_lines)} SKU${o.unmatched_lines === 1 ? ' from ShipStation isn\'t' : 's from ShipStation aren\'t'} in our product list.${canShip ? ' Use <b>Match</b> to link each one to our product. The match is remembered for future orders.' : ''}</div>` : ''}
        <div class="section-title">Items ordered</div>
        <div class="card"><ul class="list">${lines.map((l) => `
          <li><div class="grow"><div class="title" style="font-weight:500">${lineName(l)}</div>
            <div class="sub"><span class="mono">${esc(l.sku)}</span>${l.matched_sku ? ` → <span class="mono">${esc(l.matched_sku)}</span>` : ''} ${lineState(l)}</div>
            ${canShip && (!l.item_id && !l.product_id || l.matched_sku) ? `<button type="button" class="btn sm" style="margin-top:6px" data-match="${esc(l.sku)}">${l.matched_sku ? 'Change match' : 'Match'}</button>` : ''}</div>
            <div class="num">${fmtN(l.shipped)} / ${fmtN(l.quantity)}<div class="sub" style="font-weight:400">${esc(l.item_unit || '')}</div></div></li>`).join('')}</ul></div>
        <div class="section-title">Packed for this order</div>
        ${movements.length ? `<div class="card"><ul class="list">${movements.map((m) => `
          <li><div class="grow"><div class="title" style="font-weight:500">${m.item ? itemLink(m.item_id, m.item.name) : ''}${m.type === 'reversal' ? ' · Reversal' : ''}${reversed.has(m.id) ? ' · <span class="sub">reversed</span>' : ''}</div>
            <div class="sub">${fmtDate(m.created_at)}${m.created_by_email ? ' · ' + esc(who(m.created_by_email)) : ''}${m.note ? ' · ' + esc(m.note) : ''} · #${m.id}</div></div>
            <div class="num">${signed(m.qty_change)}</div></li>`).join('')}</ul></div>`
          : '<div class="empty card">Nothing packed for this order yet.</div>'}
      </div>`;
    document.body.append(ov, d);
    const close = () => { ov.remove(); d.remove(); openLayers = openLayers.filter((f) => f !== close); closeDrawer = null; };
    closeDrawer = close;
    openLayers.push(close);
    ov.onclick = close;
    $('[data-close]', d).onclick = close;
    $$('a.btn', d).forEach((a) => a.addEventListener('click', close));
    const after = (msg) => { toast(msg); if (parseHash().path === 'orders') refresh(); openOrder(o.id); };
    const c = $('#ord-cancel', d);
    if (c) c.onclick = () => confirmModal(`Cancel order ${o.order_number}?`, movements.length
      ? 'Stock already packed for it stays recorded. You can reopen it later.' : 'It moves to Cancelled. You can reopen it later.', 'Cancel order', 'out-btn',
    async () => { await store.setOrderStatus(o.id, 'cancelled'); after('Order cancelled'); });
    const r = $('#ord-reopen', d);
    if (r) r.onclick = () => store.setOrderStatus(o.id, 'open').then(() => after('Order reopened'), (e) => toast(e.message, 'error'));
    const del = $('#ord-del', d);
    if (del) del.onclick = () => confirmModal(`Delete order ${o.order_number}?`, 'Use this for orders imported by mistake. Importing the file again brings it back.', 'Delete order', 'out-btn',
      async () => { await store.deleteOrder(o.id); close(); toast('Order deleted'); refresh(); });
    $$('[data-match]', d).forEach((b) => (b.onclick = () => openMatch(b.dataset.match, () => openOrder(o.id))));
  }

  // Link a ShipStation SKU to one of our items or products. Remembered for all orders.
  async function openMatch(externalSku, done) {
    const [stock, products] = await Promise.all([store.listStock(), store.listProducts()]);
    const have = new Set(stock.map((i) => i.sku.toLowerCase()));
    const choices = stock.filter((i) => i.is_active)
      .concat(products.filter((p) => !have.has(p.sku.toLowerCase())).map((p) => ({ id: 'product:' + p.id, name: p.name, sku: p.sku, on_hand: 0, unit: '', _product: p })));
    let picked = null;
    openModal({
      title: 'Match SKU', submitLabel: 'Save match',
      body: `<p class="setup-note">ShipStation calls this item <b class="mono">${esc(externalSku)}</b>. Which of our products is it? Every order with this SKU will use the match.</p>
        <div class="field" style="margin-bottom:0"><label>Our product <span class="req">*</span></label><div id="match-pick"></div></div>`,
      onMount: (m) => mountPicker($('#match-pick', m), () => choices, null, (i) => (picked = i)),
      onSubmit: async () => {
        if (!picked) throw new Error('Choose one of our products.');
        await store.matchSku(externalSku, picked.sku);
        toast(`${externalSku} matched to ${picked.name}`);
        if (parseHash().path === 'orders') refresh();
        if (done) done();
      },
    });
  }

  // ------------------------------------------------------------ History
  // ---------- Appearance (per device; stored in localStorage "apac-theme") ----------
  // The same key is read by the small script in index.html before the page draws.
  const THEME_KEY = 'apac-theme';
  const THEMES = [
    { key: 'light', label: 'MLH colours', note: 'The default. Bright, with MLH red, blue and yellow.' },
    { key: 'dark', label: 'Dark', note: 'Night Shift. Easy on the eyes.' },
    { key: 'system', label: 'Match my device', note: 'Follows your phone or computer setting.' },
  ];
  const getTheme = () => { try { return localStorage.getItem(THEME_KEY) || 'light'; } catch (e) { return 'light'; } };
  const darkMQ = window.matchMedia ? matchMedia('(prefers-color-scheme: dark)') : null;
  function applyTheme(choice) {
    const t = choice === 'system' ? (darkMQ && darkMQ.matches ? 'dark' : 'light') : choice;
    document.documentElement.setAttribute('data-theme', t);
    const m = document.querySelector('meta[name="theme-color"]');
    if (m) m.setAttribute('content', t === 'dark' ? '#0d1117' : '#ffffff');
    const tt = document.getElementById('theme-toggle'); // sidebar quick switch (sun / moon)
    if (tt) {
      tt.innerHTML = t === 'dark' ? ICON.sun : ICON.moon;
      tt.title = t === 'dark' ? 'Switch to MLH colours' : 'Switch to dark';
    }
  }
  applyTheme(getTheme());
  if (darkMQ) {
    const onSys = () => { if (getTheme() === 'system') applyTheme('system'); };
    if (darkMQ.addEventListener) darkMQ.addEventListener('change', onSys); else if (darkMQ.addListener) darkMQ.addListener(onSys);
  }

  async function viewSettings(view) {
    const prev = (k) => k === 'system'
      ? `<div class="tprev system"><div class="half tprev light" style="border:0;height:auto"><i class="tp-side"></i><div class="tp-main"><i class="tp-bar"></i><i class="tp-card"></i></div></div><div class="half tprev dark" style="border:0;height:auto"><i class="tp-side"></i><div class="tp-main"><i class="tp-bar"></i><i class="tp-card"></i></div></div></div>`
      : `<div class="tprev ${k}"><i class="tp-side"></i><div class="tp-main"><i class="tp-bar"></i><i class="tp-card"></i></div></div>`;
    const draw = () => {
      const cur = getTheme();
      view.innerHTML = pageHead('Settings', 'Personal settings for this device.') + `
        <div class="card">
          <div class="card-head"><h2>Appearance</h2></div>
          <div class="card-pad">
            <div class="theme-opts" role="radiogroup" aria-label="Appearance">
              ${THEMES.map((t) => `<button type="button" class="theme-opt${t.key === cur ? ' on' : ''}" role="radio" aria-checked="${t.key === cur}" data-theme-opt="${t.key}">
                ${prev(t.key)}<b>${esc(t.label)}<span class="tick"></span></b><small>${esc(t.note)}</small></button>`).join('')}
            </div>
            <p class="hint" style="margin:14px 0 0;color:var(--text-3);font-size:12.5px">Saved on this device only, so each person (and each phone or computer) can choose their own.</p>
          </div>
        </div>${can('manage_users') && store.mode === 'live' ? `
        <div class="card" style="margin-top:16px">
          <div class="card-head"><h2>Stock calculations</h2><span class="badge ${inventoryOnHold() ? 'low' : 'ok'}">${inventoryOnHold() ? 'On hold' : 'On'}</span></div>
          <div class="card-pad">
            <p style="margin:0 0 12px;color:var(--text-2)">${inventoryOnHold()
              ? 'On hold while the physical stock count is awaited. Everyone sees a notice, orders follow ShipStation (an order shipped there leaves To pack and the Slack message), and the weekly low-stock Slack post is skipped.'
              : 'On: stock numbers are calculated from the entries in this app, and an order leaves To pack once it is packed here.'}</p>
            <button type="button" class="btn ${inventoryOnHold() ? 'primary' : ''}" id="hold-toggle">${inventoryOnHold() ? 'Turn stock calculations on' : 'Put stock calculations on hold'}</button>
            ${inventoryOnHold() ? '<p class="hint" style="margin:10px 0 0;color:var(--text-3);font-size:12.5px">Turn them on once the physical stock has been entered (Correct stock after a physical count, on each item). Orders shipped in ShipStation but not packed here will then show as To pack again.</p>' : ''}
          </div>
        </div>` : ''}`;
      const ht = $('#hold-toggle', view);
      if (ht) ht.onclick = () => {
        const next = !inventoryOnHold();
        confirmModal(next ? 'Put stock calculations on hold?' : 'Turn stock calculations on?',
          next ? 'Everyone will see a notice that the physical stock count is awaited, orders will follow ShipStation, and the weekly low-stock Slack post will be skipped.'
               : 'Do this once the physical stock has been entered. Stock numbers will count again, and orders shipped in ShipStation but not packed here will show as To pack again.',
          next ? 'Put on hold' : 'Turn on', 'primary', async () => {
            await store.setInventoryOnHold(next); await loadAppSettings(true);
            toast(next ? 'Stock calculations are on hold.' : 'Stock calculations are on.');
            draw();
          });
      };
      $$('[data-theme-opt]', view).forEach((b) => b.onclick = () => {
        try { localStorage.setItem(THEME_KEY, b.dataset.themeOpt); } catch (e) {}
        applyTheme(b.dataset.themeOpt);
        draw();
      });
    };
    draw();
  }

  async function viewHistory(view, params, isStale) {
    const f = { q: '', type: params.get('type') || '', from: '', to: '' };
    const admin = can('reverse');
    view.innerHTML = pageHead('History', admin
      ? 'Every stock entry ever made. Entries cannot be edited. As an admin you can reverse a wrong entry.'
      : 'Every stock entry ever made. Entries cannot be edited. Ask an admin to reverse a wrong entry.') + `
      <div class="card">
        <div class="toolbar">
          <div class="search">${ICON.search}<input class="input" id="q" placeholder="Search item, order no., party…"></div>
          <select class="select" id="type"><option value="">All entry types</option>${Object.entries(L.TYPES).map(([k, v]) => `<option value="${k}">${esc(v)}</option>`).join('')}</select>
          <input class="input" type="date" id="from" title="From date"> <span style="color:var(--text-3)">to</span> <input class="input" type="date" id="to" title="To date">
          <span class="spacer"></span><span id="count" style="color:var(--text-3);font-size:13px"></span>
          ${store.mode === 'view' ? '' : `<button class="btn sm" id="export">${ICON.download}Export</button>`}
        </div>
        <div class="table-wrap"><table>
          <thead><tr><th>When</th><th>Item</th><th>Type</th><th class="num">Change</th><th class="num">Balance</th><th>Order / ref.</th><th>Reason / note</th><th>By</th>${admin ? '<th></th>' : ''}</tr></thead>
          <tbody id="rows"><tr><td colspan="9"><div class="empty">Loading…</div></td></tr></tbody>
        </table></div>
      </div>`;
    $('#type').value = f.type;
    let list = [], reversed = new Set();

    const filtered = () => {
      const terms = f.q.toLowerCase().split(/\s+/).filter(Boolean);
      return list.filter((m) => {
        const hay = [m.item && m.item.name, m.item && m.item.sku, m.reason, m.reference, m.party, m.note, m.created_by_email, '#' + m.id].join(' ').toLowerCase();
        return terms.every((t) => hay.includes(t));
      });
    };
    const draw = () => {
      const rows = filtered();
      $('#count').textContent = `${rows.length} entr${rows.length === 1 ? 'y' : 'ies'}`;
      $('#rows').innerHTML = rows.length ? rows.map((m) => {
        const isRev = reversed.has(m.id);
        return `<tr class="${isRev ? 'muted' : ''}">
          <td><div>${fmtShort(m.created_at)}</div><div class="sub-line">#${m.id}</div></td>
          <td><div class="main-line">${m.item ? itemLink(m.item_id, m.item.name) : ''}</div><div class="sub-line mono">${esc(m.item ? m.item.sku : '')}</div></td>
          <td>${typeBadge(m.type)}${isRev ? '<div class="sub-line">Reversed</div>' : ''}</td>
          <td class="num">${signed(m.qty_change)}</td>
          <td class="num">${fmtN(m.balance_after)}</td>
          <td><div class="mono">${m.order_id ? orderLink(m.order_id, m.reference) : esc(m.reference || '')}</div>${m.party ? `<div class="sub-line">${esc(m.party)}</div>` : ''}</td>
          <td class="wrap">${m.type === 'ship' ? '' : esc(m.reason || '')}${m.note ? `<div class="sub-line">${esc(m.note)}</div>` : ''}</td>
          <td style="color:var(--text-3)" title="${esc(m.created_by_email || '')}">${esc(who(m.created_by_email))}</td>
          ${admin ? `<td>${m.type !== 'reversal' && !isRev ? `<button class="btn sm" data-rev="${m.id}">Reverse</button>` : ''}</td>` : ''}
        </tr>`;
      }).join('') : '<tr><td colspan="9"><div class="empty"><strong>No entries found</strong>Try different filters.</div></td></tr>';
      $$('[data-rev]').forEach((b) => (b.onclick = () => {
        const m = list.find((x) => x.id === Number(b.dataset.rev));
        openModal({
          title: `Reverse entry #${m.id}?`, submitLabel: 'Reverse entry', submitClass: 'out-btn',
          body: `<p style="margin:0 0 16px;color:var(--text-2)">This adds a new entry of <b>${m.qty_change > 0 ? '−' : '+'}${fmtN(Math.abs(m.qty_change))} ${esc(m.item ? m.item.unit : '')}</b> for <b>${esc(m.item ? m.item.name : '')}</b> to cancel it out. The original stays in history.</p>
            <div class="field" style="margin:0"><label>Why are you reversing it?</label><input class="input" name="note" placeholder="e.g. Wrong quantity entered"></div>`,
          onSubmit: async (fd) => { await store.reverseMovement(m.id, fd.get('note')); toast(`Entry #${m.id} reversed`); load(); },
        });
      }));
    };
    const load = async () => {
      const opts = { limit: 2000, type: f.type || undefined };
      if (f.from) opts.from = new Date(f.from + 'T00:00:00').toISOString();
      if (f.to) { const d = new Date(f.to + 'T00:00:00'); d.setDate(d.getDate() + 1); opts.to = d.toISOString(); }
      const [data, revs] = await Promise.all([store.listMovements(opts), store.listMovements({ type: 'reversal', limit: 5000 })]);
      if (isStale()) return;
      list = data;
      reversed = new Set(revs.map((m) => m.reverses_id));
      draw();
    };
    $('#q').oninput = (e) => { f.q = e.target.value; draw(); };
    $('#type').onchange = (e) => { f.type = e.target.value; load(); };
    $('#from').onchange = (e) => { f.from = e.target.value; load(); };
    $('#to').onchange = (e) => { f.to = e.target.value; load(); };
    if ($('#export')) $('#export').onclick = () => download(`stock-history-${new Date().toISOString().slice(0, 10)}.csv`, L.toCSV(filtered(), [
      { label: 'Entry #', value: 'id' }, { label: 'Date', value: (m) => fmtDate(m.created_at) },
      { label: 'Item code', value: (m) => m.item && m.item.sku }, { label: 'Item', value: (m) => m.item && m.item.name },
      { label: 'Type', value: (m) => typeLabel(m.type) }, { label: 'Change', value: 'qty_change' }, { label: 'Balance after', value: 'balance_after' },
      { label: 'Order / reference', value: 'reference' }, { label: 'Ship to / from', value: 'party' },
      { label: 'Reason', value: 'reason' }, { label: 'Note', value: 'note' },
      { label: 'By', value: 'created_by_email' }, { label: 'Reverses entry #', value: 'reverses_id' },
    ]));
    await load();
  }

  // ------------------------------------------------------------ Team (users & permissions)
  const roleLabel = (u) => {
    const base = L.ROLES[u.role] || '—';
    return L.ROLE_PERMS[u.role] && !L.samePerms(u.perms || [], L.ROLE_PERMS[u.role]) ? `${base} (custom)` : base;
  };

  function permMatrix(selected, isAdmin) {
    return `<div class="perm-grid">
      <div class="perm-row perm-view"><span>View dashboard, inventory, history, export</span><span class="badge plain">Everyone</span></div>
      ${L.PERMISSIONS.map(([k, label]) => `
        <label class="perm-row"><span>${esc(label)}</span><input type="checkbox" name="perm" value="${k}" ${isAdmin || selected.includes(k) ? 'checked' : ''} ${isAdmin ? 'disabled' : ''}></label>`).join('')}
    </div>`;
  }

  function userFields(u, isNew) {
    u = u || { role: 'staff', perms: L.ROLE_PERMS.staff };
    return `
      <div class="field-row">
        <div class="field"><label>Full name</label><input class="input" name="full_name" value="${esc(u.full_name || '')}" placeholder="e.g. Asha Rao"></div>
        <div class="field"><label>Email ${isNew ? '<span class="req">*</span>' : ''}</label><input class="input" name="email" type="email" value="${esc(u.email || '')}" ${isNew ? '' : 'disabled'} placeholder="name@mlh.io"></div>
      </div>
      ${isNew ? `<div class="field"><label>Temporary password <span class="req">*</span></label>
        <div style="display:flex;gap:8px"><input class="input mono" name="password" style="flex:1" value="${esc(tempPassword())}"><button type="button" class="btn" id="gen-pw">New</button></div>
        <span class="hint">Share this with them. They can change it from My account after signing in.</span></div>` : ''}
      <div class="field"><label>Role <span class="req">*</span></label>
        <div class="seg role-seg">${Object.entries(L.ROLES).map(([k, v]) => `<button type="button" data-role="${k}" class="${u.role === k ? 'on' : ''}">${esc(v)}</button>`).join('')}</div>
        <input type="hidden" name="role" value="${esc(u.role)}"></div>
      <div class="field" style="margin-bottom:0"><label>Permissions</label>${permMatrix(u.perms || [], u.role === 'admin')}
        <span class="hint" id="perm-hint">${permHint(u.role)}</span></div>`;
  }

  const permHint = (role) => role === 'admin'
    ? 'Admins can always do everything. Choose another role to customise.'
    : 'Choosing a role fills these in. Tick or untick to customise for this person.';

  function tempPassword() {
    const words = ['parcel', 'sticker', 'banner', 'postcard', 'standee', 'tape', 'flyer', 'crate'];
    const a = new Uint32Array(3); (window.crypto || {}).getRandomValues ? crypto.getRandomValues(a) : a.forEach((_, i) => (a[i] = Math.random() * 1e9));
    return `${words[a[0] % words.length]}-${words[a[1] % words.length]}-${1000 + (a[2] % 9000)}`;
  }

  function wireUserForm(form) {
    $$('.role-seg button', form).forEach((b) => (b.onclick = () => {
      $$('.role-seg button', form).forEach((x) => x.classList.toggle('on', x === b));
      $('input[name=role]', form).value = b.dataset.role;
      const admin = b.dataset.role === 'admin';
      $$('input[name=perm]', form).forEach((c) => { c.checked = admin || L.ROLE_PERMS[b.dataset.role].includes(c.value); c.disabled = admin; });
      $('#perm-hint', form).textContent = permHint(b.dataset.role);
    }));
    const gen = $('#gen-pw', form);
    if (gen) gen.onclick = () => { $('input[name=password]', form).value = tempPassword(); };
  }
  const formPerms = (form) => $$('input[name=perm]:checked', form).map((c) => c.value);

  async function viewTeam(view, params, isStale) {
    const [team, links] = await Promise.all([store.listTeam(), store.mode === 'live' ? store.listViewLinks().catch(() => []) : []]);
    if (isStale()) return;
    const me = (user && user.email || '').toLowerCase();
    view.innerHTML = pageHead('Team', 'Who can sign in and what they can do. Deactivated people can\'t sign in, but their history is kept.',
      `<button class="btn primary" id="add-user">${ICON.plus}Add user</button>`) + `
      <div class="card"><div class="table-wrap"><table>
        <thead><tr><th>Person</th><th>Role</th><th>Can do</th><th>Status</th><th></th></tr></thead>
        <tbody>${team.map((u) => {
          const perms = u.perms || [];
          const isMe = (u.email || '').toLowerCase() === me;
          return `<tr class="${u.is_active ? '' : 'muted'}">
            <td><div class="main-line">${esc(u.full_name || who(u.email))}${isMe ? ' <span class="badge plain role">You</span>' : ''}</div><div class="sub-line">${esc(u.email)}</div></td>
            <td>${esc(roleLabel(u))}</td>
            <td class="wrap" style="max-width:340px"><div class="sub-line" style="font-size:12.5px">${perms.length ? perms.map((p) => esc((L.PERMISSIONS.find((x) => x[0] === p) || [p, p])[1])).join(' · ') : 'View only'}</div></td>
            <td>${u.is_active ? '<span class="badge ok">Active</span>' : '<span class="badge plain">Deactivated</span>'}</td>
            <td style="text-align:right"><div class="row-actions" style="justify-content:flex-end">
              <button class="btn sm" data-edit="${esc(u.user_id)}">Edit</button>
              ${store.mode === 'live' ? `<button class="btn sm" data-pw="${esc(u.user_id)}">Reset password</button>` : ''}
              ${isMe ? '' : `<button class="btn sm ${u.is_active ? 'danger' : ''}" data-active="${esc(u.user_id)}">${u.is_active ? 'Deactivate' : 'Reactivate'}</button>`}
            </div></td></tr>`;
        }).join('')}</tbody>
      </table></div></div>
      ${store.mode === 'live' ? viewLinksCard(links) : ''}
      <div class="card card-pad" style="margin-top:16px">
        <div class="section-title" style="margin-top:0">What each role can do</div>
        <div class="table-wrap"><table class="matrix">
          <thead><tr><th>Permission</th>${Object.values(L.ROLES).map((r) => `<th style="text-align:center">${esc(r)}</th>`).join('')}</tr></thead>
          <tbody><tr><td>View dashboard, inventory, history, export</td>${Object.keys(L.ROLES).map(() => '<td class="tick">✓</td>').join('')}</tr>
          ${L.PERMISSIONS.map(([k, label]) => `<tr><td>${esc(label)}</td>${Object.keys(L.ROLES).map((r) => `<td class="tick">${L.ROLE_PERMS[r].includes(k) ? '✓' : '<span class="no">–</span>'}</td>`).join('')}</tr>`).join('')}
          </tbody></table></div>
      </div>`;

    wireViewLinks(view);
    const byId = new Map(team.map((u) => [u.user_id, u]));
    $('#add-user').onclick = () => openModal({
      title: 'Add user', submitLabel: 'Create user', body: userFields(null, true), onMount: wireUserForm,
      onSubmit: async (fd, form) => {
        const pw = fd.get('password');
        await store.createUser({ email: fd.get('email'), full_name: fd.get('full_name'), password: pw, role: fd.get('role'), perms: formPerms(form) });
        refresh();
        openModal({
          title: 'User created', submitLabel: 'Done', onSubmit: async () => {},
          body: `<p class="setup-note">Send these to <b>${esc(fd.get('full_name') || fd.get('email'))}</b>. They can change the password from <b>My account</b> after signing in.</p>
            <div class="avail" style="margin:0"><div><div class="label">Sign in at</div><div class="val" style="font-size:14px">${esc(location.origin + location.pathname)}</div>
            <div class="label" style="margin-top:8px">Email</div><div class="val mono" style="font-size:14px">${esc(String(fd.get('email')).trim().toLowerCase())}</div>
            <div class="label" style="margin-top:8px">Temporary password</div><div class="val mono" style="font-size:14px">${esc(pw)}</div></div></div>`,
        });
      },
    });
    $$('[data-edit]').forEach((b) => (b.onclick = () => {
      const u = byId.get(b.dataset.edit);
      openModal({
        title: `Edit ${u.full_name || u.email}`, submitLabel: 'Save changes', body: userFields(u, false), onMount: wireUserForm,
        onSubmit: async (fd, form) => {
          await store.setUserAccess(u.user_id, { full_name: fd.get('full_name'), role: fd.get('role'), perms: formPerms(form) });
          toast('Permissions saved');
          if ((u.email || '').toLowerCase() === me) { await store.init(); renderShell(); }
          refresh();
        },
      });
    }));
    $$('[data-pw]').forEach((b) => (b.onclick = () => {
      const u = byId.get(b.dataset.pw);
      const pw = tempPassword();
      openModal({
        title: `Reset password for ${u.full_name || u.email}`, submitLabel: 'Set password',
        body: `<div class="field" style="margin:0"><label>New temporary password</label><input class="input mono" name="password" value="${esc(pw)}"><span class="hint">Share it with them; they can change it from My account.</span></div>`,
        onSubmit: async (fd) => { await store.resetPassword(u.user_id, fd.get('password')); toast(`Password reset for ${u.email}`); },
      });
    }));
    $$('[data-active]').forEach((b) => (b.onclick = () => {
      const u = byId.get(b.dataset.active);
      if (u.is_active) {
        confirmModal(`Deactivate ${u.full_name || u.email}?`, 'They will be signed out and can no longer sign in. Their entries stay in history. You can reactivate them any time.', 'Deactivate', 'out-btn',
          async () => { await store.setUserActive(u.user_id, false); toast('User deactivated'); refresh(); });
      } else {
        store.setUserActive(u.user_id, true).then(() => { toast('User reactivated'); refresh(); }, (e) => toast(e.message, 'error'));
      }
    }));
  }

  // ---------- View-only links (admins, on the Team page): shared, 1 to 72 hours, ship-to details optional
  const viewLinkStatus = (l) => !l.claimed_at ? '<span class="badge ok">Not opened yet</span>'
    : l.multi_use ? `<span class="badge plain">Opened ${Number(l.open_count) || 1} time${Number(l.open_count) === 1 ? '' : 's'}</span><div class="sub-line">last ${esc(fmtTime(l.last_seen_at || l.claimed_at))}</div>`
      : `<span class="badge low">Opened ${esc(fmtTime(l.claimed_at))}</span>`;
  const viewLinkKind = (l) => `${l.multi_use ? 'Shared' : 'Single use'} · ${l.include_addresses ? '<b>with ship-to details</b>' : 'no ship-to details'}`;
  const viewLinkLive = (l) => !l.revoked_at && new Date(l.expires_at) > new Date();
  const minutesLeft = (l) => Math.max(1, Math.ceil((new Date(l.expires_at) - Date.now()) / 60000));
  const timeLeft = (l) => { const m = minutesLeft(l); return m < 60 ? `${m} min left` : `${Math.floor(m / 60)} h ${m % 60} min left`; };
  function viewLinksCard(all) {
    // Only links that still work; revoked and expired ones drop off the list.
    const links = all.filter(viewLinkLive);
    return `<div class="card" style="margin-top:16px">
      <div class="card-head"><h2>View-only links</h2><button class="btn sm primary" id="new-view-link">${ICON.plus}Create view-only link</button></div>
      <div class="card-pad" style="padding-bottom:4px">
        <p class="setup-note" style="margin:0">Let people look around the app without an account, for example for a demo. Anyone with the link can open it, as many people as you like, until it expires (you choose <b>1 to 72 hours</b>, 5 by default) or you revoke it.
          They can't change, delete or download anything, and they don't see the team list or photos. Ship-to names, addresses and phone numbers are shown <b>only if you tick that option</b> for the link.</p>
      </div>
      <div class="section-title" style="margin:12px 20px 8px">Live links (${links.length})</div>
      ${links.length ? `<div class="table-wrap"><table>
        <thead><tr><th>Created</th><th>For</th><th>Status</th><th>Works until</th><th></th></tr></thead>
        <tbody>${links.map((l) => `<tr>
          <td><div class="main-line">${esc(fmtDate(l.created_at))}</div><div class="sub-line">${esc(l.created_by_email || '')}</div></td>
          <td class="wrap"><div class="main-line">${esc(l.note || '—')}</div><div class="sub-line">${viewLinkKind(l)}</div></td>
          <td>${viewLinkStatus(l)}</td>
          <td><div class="main-line">${esc(fmtTime(l.expires_at))}</div><div class="sub-line">${timeLeft(l)}</div></td>
          <td style="text-align:right"><button class="btn sm danger" data-revoke-link="${esc(l.id)}">Revoke now</button></td></tr>`).join('')}</tbody>
      </table></div>` : '<p class="hint" style="margin:0 20px 16px;color:var(--text-3);font-size:13px">No live links. Revoked and expired links stop working and drop off this list.</p>'}
    </div>`;
  }
  function wireViewLinks(view) {
    const nb = $('#new-view-link', view);
    if (!nb) return;
    nb.onclick = () => openModal({
      title: 'Create view-only link', submitLabel: 'Create link',
      body: `<div class="field" style="margin:0"><label>Who is it for? <span class="hint">(optional, only you and other admins see this)</span></label>
        <input class="input" name="note" maxlength="200" placeholder="e.g. Hackathon demo"></div>
        <div class="field" style="margin:12px 0 0"><label>Works for</label>
          <select class="select" name="hours" style="width:100%"><option value="1">1 hour</option><option value="5" selected>5 hours</option><option value="12">12 hours</option><option value="24">24 hours</option><option value="72">3 days</option></select></div>
        <label class="check" style="margin-top:12px"><input type="checkbox" name="addr"> Include ship-to names, addresses and phone numbers</label>
        <p class="setup-note" style="margin:12px 0 0">Anyone with the link can view the app, as many people as you like, until it expires or you revoke it. They can't change, delete or download anything. Leave ship-to details off if the link will be shared widely.</p>`,
      onSubmit: async (fd) => {
        const r = await store.createViewLink(String(fd.get('note') || '').trim(), Number(fd.get('hours')) || 5, fd.get('addr') === 'on');
        const url = `${location.origin}${location.pathname}#/view/${r.token}`;
        refresh();
        openModal({
          title: 'View-only link ready', submitLabel: 'Done', onSubmit: async () => {},
          body: `<p class="setup-note" style="margin-top:0">Copy it now: for safety it <b>can't be shown again</b>. If it gets lost, revoke it and create a new one.</p>
            <div class="field" style="margin:0"><label>Link</label>
              <div style="display:flex;gap:8px"><input class="input mono" id="vl-url" readonly value="${esc(url)}" style="flex:1;min-width:0">
              <button type="button" class="btn primary" id="vl-copy">${ICON.copy || ''}Copy</button></div>
              <span class="hint">Anyone with it can view the app until ${esc(fmtTime(r.expires_at))}${r.include_addresses ? ', including ship-to details' : ''}. Revoke it on this page to stop it sooner.</span></div>`,
          onMount: (m) => {
            $('#vl-copy', m).onclick = () => copyText(url, 'Link copied');
            const inp = $('#vl-url', m); inp.onfocus = () => inp.select();
          },
        });
      },
    });
    $$('[data-revoke-link]', view).forEach((b) => (b.onclick = () =>
      confirmModal('Revoke this link now?', 'It stops working straight away, including for anyone looking at it right now, and drops off the list. This can\'t be undone; create a new link if needed.', 'Revoke now', 'out-btn',
        async () => { await store.revokeViewLink(b.dataset.revokeLink); toast('Link revoked: it no longer works'); refresh(); })));
  }

  function openMyAccount() {
    const a = store.access || {};
    const perms = a.perms || [];
    openModal({
      title: 'My account', submitLabel: store.mode === 'live' ? 'Change password' : 'Close',
      body: `<div class="meta-grid" style="margin-top:0">
          <div><div class="k">Name</div><div class="v">${esc(a.full_name || '—')}</div></div>
          <div><div class="k">Email</div><div class="v">${esc(user.email)}</div></div>
          <div><div class="k">Role</div><div class="v">${esc(roleLabel({ role: a.role, perms }))}</div></div>
        </div>
        <div class="section-title" style="margin-top:0">You can</div>
        <ul class="perm-list"><li>View dashboard, inventory, history and export</li>${perms.map((p) => `<li>${esc((L.PERMISSIONS.find((x) => x[0] === p) || [p, p])[1])}</li>`).join('')}</ul>
        ${store.mode === 'live' ? `<div class="section-title">Change password</div>
          <div class="field-row"><div class="field" style="margin:0"><input class="input" type="password" name="pw1" placeholder="New password (8+ characters)" autocomplete="new-password"></div>
          <div class="field" style="margin:0"><input class="input" type="password" name="pw2" placeholder="Repeat new password" autocomplete="new-password"></div></div>` : ''}`,
      onSubmit: async (fd) => {
        if (store.mode !== 'live') return;
        if (fd.get('pw1') !== fd.get('pw2')) throw new Error('The two passwords don\'t match.');
        await store.changeMyPassword(fd.get('pw1'));
        toast('Password changed');
      },
    });
  }

  // ------------------------------------------------------------ Import
  async function viewImport(view, params, isStale) {
    const stock = await store.listStock();
    if (isStale()) return;
    const existing = new Set(stock.map((i) => i.sku.toLowerCase()));
    view.innerHTML = pageHead('Import items', 'Set up all your items and their day-0 stock in one go from a spreadsheet') + `
      <div class="steps">
        <div class="card step"><div class="n">1</div><h3>Download the template</h3><p>A ready-made sheet with the right columns and an example row for each category.</p>
          <button class="btn sm" id="tpl">${ICON.download}Download template</button></div>
        <div class="card step"><div class="n">2</div><h3>Fill it in</h3><p>One row per item. <b>category</b>: Partner prizes, Print material, Partner swag, Other consumables or Event supplies. <b>opening_qty</b> is how many you have today. Save as CSV.</p></div>
        <div class="card step"><div class="n">3</div><h3>Upload and check</h3><p>We check every row before saving. If any row has a problem, nothing is imported until it is fixed.</p></div>
      </div>
      <div class="card card-pad" style="margin-bottom:16px">
        <label class="drop" id="drop">${ICON.upload.replace('<svg', '<svg style="width:22px;height:22px;display:block;margin:0 auto 8px"')}
          <b style="color:var(--text)">Choose a CSV file</b> or drag it here
          <input type="file" accept=".csv,text/csv" id="file" hidden></label>
        <div style="margin-top:10px;text-align:center"><button class="btn link" id="paste-toggle">or paste the rows instead</button></div>
        <div id="paste" hidden style="margin-top:12px">
          <textarea class="input" id="paste-text" rows="6" style="width:100%" placeholder="sku,name,category,model_number,unit,reorder_level,opening_qty,notes"></textarea>
          <button class="btn" id="paste-go" style="margin-top:8px">Check rows</button>
        </div>
      </div>
      <div id="preview"></div>`;

    $('#tpl').onclick = () => download('inventory-template.csv', L.CSV_TEMPLATE);
    $('#paste-toggle').onclick = () => { $('#paste').hidden = !$('#paste').hidden; };
    $('#paste-go').onclick = () => check($('#paste-text').value);
    const drop = $('#drop');
    const readFile = (file) => { if (!file) return; const r = new FileReader(); r.onload = () => check(r.result); r.readAsText(file); };
    $('#file').onchange = (e) => readFile(e.target.files[0]);
    drop.ondragover = (e) => { e.preventDefault(); drop.classList.add('over'); };
    drop.ondragleave = () => drop.classList.remove('over');
    drop.ondrop = (e) => { e.preventDefault(); drop.classList.remove('over'); readFile(e.dataTransfer.files[0]); };

    function check(text) {
      const { rows, unknownHeaders } = L.rowsFromCSV(text);
      const seen = new Set();
      const results = rows.map((r) => {
        try {
          const d = L.normalizeItem(r);
          const opening = L.normalizeOpening(r.opening_qty);
          const key = d.sku.toLowerCase();
          if (existing.has(key)) throw new Error('This item code already exists in your inventory.');
          if (seen.has(key)) throw new Error('This item code appears more than once in the file.');
          seen.add(key);
          return { row: r, d, opening, error: null };
        } catch (e) { return { row: r, d: null, opening: null, error: e.message }; }
      });
      const bad = results.filter((x) => x.error).length;
      const missing = ['sku', 'name', 'category'].filter((k) => rows.length && !(k in rows[0]));
      const preview = $('#preview');
      if (!rows.length) { preview.innerHTML = '<div class="card empty"><strong>No rows found</strong>Make sure the first line has column names and there is at least one item below it.</div>'; return; }
      preview.innerHTML = `
        <div class="card">
          <div class="card-head"><div>
            <h2>${bad ? `${bad} of ${rows.length} rows need fixing` : `${rows.length} items ready to import`}</h2>
            <div style="font-size:13px;color:var(--text-3)">${missing.length ? `Missing column(s): <b>${missing.join(', ')}</b>. ` : ''}${unknownHeaders.length ? `Ignored column(s): ${esc(unknownHeaders.join(', '))}. ` : ''}${bad ? 'Fix the highlighted rows in your sheet and upload again.' : `Total opening stock: ${fmtN(results.reduce((s, x) => s + x.opening, 0))} units.`}</div>
          </div>
          <button class="btn primary" id="do-import" ${bad ? 'disabled' : ''}>Import ${rows.length} items</button></div>
          <div class="table-wrap"><table>
            <thead><tr><th>#</th><th>Code</th><th>Name</th><th>Category</th><th>Model</th><th>Unit</th><th class="num">Reorder</th><th class="num">Opening</th><th>Check</th></tr></thead>
            <tbody>${results.map((x, n) => `
              <tr class="${x.error ? 'row-err' : ''}"><td>${n + 1}</td>
                <td class="mono">${esc(x.row.sku)}</td><td>${esc(x.row.name)}</td>
                <td>${esc(x.d ? catLabel(x.d.category) : x.row.category)}</td><td>${esc(x.row.model_number)}</td>
                <td>${esc(x.d ? x.d.unit : x.row.unit)}</td><td class="num">${esc(x.row.reorder_level)}</td><td class="num">${esc(x.row.opening_qty)}</td>
                <td>${x.error ? `<div class="err-text">${esc(x.error)}</div>` : '<span class="badge ok">OK</span>'}</td></tr>`).join('')}
            </tbody></table></div>
        </div>`;
      const go = $('#do-import');
      go.onclick = async () => {
        go.disabled = true; go.textContent = 'Importing…';
        try {
          const n = await store.importItems(rows);
          toast(`Imported ${n} items`);
          location.hash = '#/inventory';
        } catch (e) { toast(e.message, 'error'); go.disabled = false; go.textContent = `Import ${rows.length} items`; }
      };
    }
  }

  // ------------------------------------------------------------ boot
  async function boot() {
    document.title = (CFG.COMPANY_NAME || 'Warehouse') + ' · Inventory';
    store = window.createStore();
    try { user = await store.init(); }
    catch (e) {
      if (store.mode === 'view') { history.replaceState(null, '', location.pathname); return renderViewEnded(e.message); }
      root.innerHTML = `<div class="login"><div class="card"><h1>Can't connect</h1><p>${esc(e.message)}</p><button class="btn primary" onclick="location.reload()">Try again</button></div></div>`;
      return;
    }
    window.addEventListener('hashchange', route);
    if (!user) return renderLogin();
    if (store.mode === 'live' && !(store.access && store.access.is_active)) return renderNoAccess();
    if (store.mode === 'view' && store.expiresAt) {
      const left = new Date(store.expiresAt).getTime() - Date.now();
      viewTimer = setTimeout(() => renderViewEnded('This view-only link has expired. Ask for a new one.'), Math.max(0, Math.min(left, 2147483000)));
    }
    renderShell();
    route();
  }
  boot();
})();
