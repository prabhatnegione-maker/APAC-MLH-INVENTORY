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
  const statusBadge = (i) => i.is_active === false
    ? '<span class="badge plain">Archived</span>'
    : `<span class="badge ${i.status}">${STATUS_LABEL[i.status]}</span>`;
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
    logout: P('<path d="M15 4h3a2 2 0 012 2v12a2 2 0 01-2 2h-3M10 17l5-5-5-5M15 12H3"/>'),
    devices: P('<rect x="6" y="6" width="12" height="12" rx="2"/><path d="M9 2v4M15 2v4M9 18v4M15 18v4M2 9h4M2 15h4M18 9h4M18 15h4"/>'),
    print: P('<path d="M14 3H7a2 2 0 00-2 2v14a2 2 0 002 2h10a2 2 0 002-2V8z"/><path d="M14 3v5h5M9 13h6M9 17h6"/>'),
    consumables: P('<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="3"/>'),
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
    const blob = new Blob(['﻿' + text], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  const pageHead = (title, sub, actions = '') => `
    <div class="page-head">
      <div><h1>${esc(title)}</h1>${sub ? `<p>${esc(sub)}</p>` : ''}</div>
      <div class="page-actions">${actions}</div>
    </div>`;

  // ------------------------------------------------------------ overlays
  let openLayers = [];
  function closeTop() { const l = openLayers.pop(); if (l) l(); }
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && openLayers.length) closeTop(); });

  function openModal({ title, body, submitLabel = 'Save', submitClass = 'primary', onSubmit, onMount }) {
    const ov = document.createElement('div'); ov.className = 'overlay';
    const m = document.createElement('form'); m.className = 'modal'; m.noValidate = true; m.autocomplete = 'off';
    m.innerHTML = `
      <div class="modal-head"><h2>${esc(title)}</h2><button type="button" class="icon-btn" data-close aria-label="Close">${ICON.x}</button></div>
      <div class="modal-body"><div class="form-error"></div>${body}</div>
      <div class="modal-foot"><button type="button" class="btn" data-close>Cancel</button><button type="submit" class="btn ${submitClass}">${esc(submitLabel)}</button></div>`;
    document.body.append(ov, m);
    const close = () => { ov.remove(); m.remove(); openLayers = openLayers.filter((f) => f !== close); };
    openLayers.push(close);
    ov.onclick = close;
    $$('[data-close]', m).forEach((b) => (b.onclick = close));
    m.onsubmit = async (e) => {
      e.preventDefault();
      const btn = $('button[type=submit]', m);
      const err = $('.form-error', m);
      err.textContent = ''; btn.disabled = true;
      try { await onSubmit(new FormData(m), m); close(); }
      catch (ex) { err.textContent = ex.message; }
      finally { btn.disabled = false; }
    };
    if (onMount) onMount(m);
    const first = $('input:not([type=hidden]), select, textarea', m);
    if (first) first.focus();
    return { close, el: m };
  }

  function confirmModal(title, text, label, cls, action) {
    openModal({ title, body: `<p style="margin:0;color:var(--text-2)">${esc(text)}</p>`, submitLabel: label, submitClass: cls, onSubmit: action });
  }

  // ------------------------------------------------------------ app state & routing
  let store, user, routeSeq = 0;

  const NAV = [
    { path: 'dashboard', label: 'Dashboard', icon: 'grid' },
    { path: 'inventory', label: 'Inventory', icon: 'box' },
    'sep',
    { path: 'out', label: 'Stock out', icon: 'out' },
    { path: 'in', label: 'Stock in', icon: 'in' },
    'sep',
    { path: 'history', label: 'History', icon: 'history' },
    { path: 'import', label: 'Import items', icon: 'upload' },
  ];
  const ROUTES = {
    dashboard: viewDashboard,
    inventory: viewInventory,
    out: (v, p, s) => viewMovement(v, p, s, 'out'),
    in: (v, p, s) => viewMovement(v, p, s, 'in'),
    history: viewHistory,
    import: viewImport,
  };

  function parseHash() {
    const h = location.hash.replace(/^#\/?/, '');
    const [path, qs] = h.split('?');
    return { path: ROUTES[path] ? path : 'dashboard', params: new URLSearchParams(qs || '') };
  }

  async function route() {
    const { path, params } = parseHash();
    const my = ++routeSeq;
    const isStale = () => my !== routeSeq;
    $$('.nav a').forEach((a) => a.classList.toggle('active', a.dataset.path === path));
    const view = $('#view');
    if (!view) return;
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
            ? `<div class="brand brand-img"><img src="${esc(CFG.LOGO_URL)}" alt="${esc(company)}"><small>Inventory</small></div>`
            : `<div class="brand"><div class="brand-mark">${LOGO}</div><div>${esc(company)}<small>Inventory</small></div></div>`}
          <nav class="nav">
            ${NAV.map((n) => n === 'sep' ? '<div class="nav-sep"></div>'
              : `<a href="#/${n.path}" data-path="${n.path}" title="${n.label}">${ICON[n.icon]}<span class="lbl">${n.label}</span></a>`).join('')}
          </nav>
          <div class="sidebar-foot">
            ${store.mode === 'demo' ? `
              <div class="mode-card"><strong>Demo mode</strong>Data is saved in this browser only. Connect Supabase to share it with your team.
                <div class="row-actions"><button class="btn sm" id="demo-sample">Reset sample</button><button class="btn sm" id="demo-empty">Start empty</button></div>
              </div>` : ''}
            <div class="user-row"><span title="${esc(user.email)}">${esc(user.email)}</span>
              ${store.mode === 'live' ? `<button class="icon-btn" id="signout" title="Sign out">${ICON.logout}</button>` : ''}</div>
          </div>
        </aside>
        <main class="main" id="view"></main>
      </div>`;
    const so = $('#signout');
    if (so) so.onclick = async () => { await store.signOut(); location.hash = ''; renderLogin(); };
    const ds = $('#demo-sample');
    if (ds) ds.onclick = () => confirmModal('Reset to sample data?', 'This replaces everything in demo mode with the sample items.', 'Reset', 'primary', async () => { store.resetSample(); refresh(); toast('Sample data loaded'); });
    const de = $('#demo-empty');
    if (de) de.onclick = () => confirmModal('Start with an empty inventory?', 'This clears all demo items and history in this browser.', 'Clear everything', 'out-btn', async () => { store.resetEmpty(); refresh(); toast('Inventory cleared'); });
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
        renderShell(); route();
      } catch (ex) { $('.form-error', f).textContent = ex.message; btn.disabled = false; }
    };
  }

  // ------------------------------------------------------------ Dashboard
  async function viewDashboard(view, params, isStale) {
    const [stock, recent, today] = await Promise.all([
      store.listStock(), store.listMovements({ limit: 8 }), store.listMovements({ from: startOfToday() }),
    ]);
    if (isStale()) return;
    const active = stock.filter((i) => i.is_active);
    const units = active.reduce((s, i) => s + i.on_hand, 0);
    const low = active.filter((i) => i.status === 'low');
    const out = active.filter((i) => i.status === 'out');
    const sumType = (t) => today.filter((m) => m.type === t).reduce((s, m) => s + Math.abs(m.qty_change), 0);
    const attention = active.filter((i) => i.status !== 'ok')
      .sort((a, b) => (a.status === b.status ? a.on_hand - b.on_hand : a.status === 'out' ? -1 : 1));

    const actions = `<a class="btn" href="#/in">${ICON.in}Stock in</a><a class="btn primary" href="#/out">${ICON.out}Stock out</a>`;

    if (!active.length) {
      view.innerHTML = pageHead('Dashboard', 'Overview of stock across the warehouse', actions) + `
        <div class="card empty" style="padding:56px 20px">
          <strong>No items yet</strong>Add your items with their day-0 stock to get started.
          <div class="row-actions" style="justify-content:center;margin-top:16px">
            <a class="btn" href="#/import">${ICON.upload}Import from spreadsheet</a>
            <a class="btn primary" href="#/inventory?add=1">${ICON.plus}Add an item</a>
          </div>
        </div>`;
      return;
    }

    const cats = Object.keys(L.CATEGORIES).map((c) => {
      const its = active.filter((i) => i.category === c);
      return { c, items: its.length, units: its.reduce((s, i) => s + i.on_hand, 0), flags: its.filter((i) => i.status !== 'ok').length };
    });

    view.innerHTML = pageHead('Dashboard', 'Overview of stock across the warehouse', actions) + `
      <div class="grid kpis">
        <div class="card kpi"><div class="kpi-label">Items tracked</div><div class="kpi-value">${fmtN(active.length)}</div><div class="kpi-sub">across ${cats.filter((c) => c.items).length} categories</div></div>
        <div class="card kpi"><div class="kpi-label">Units in stock</div><div class="kpi-value">${fmtN(units)}</div><div class="kpi-sub">all items combined</div></div>
        <div class="card kpi ${low.length ? 'warn' : ''}"><div class="kpi-label">Low stock</div><div class="kpi-value">${fmtN(low.length)}</div><div class="kpi-sub">at or below reorder level</div></div>
        <div class="card kpi ${out.length ? 'bad' : ''}"><div class="kpi-label">Out of stock</div><div class="kpi-value">${fmtN(out.length)}</div><div class="kpi-sub">items at zero</div></div>
      </div>
      <div class="card today-strip"><span>Today</span>
        <span><b>${fmtN(today.length)}</b> entries</span>
        <span><b>${fmtN(sumType('out'))}</b> units out</span>
        <span><b>${fmtN(sumType('in'))}</b> units in</span>
      </div>
      <div class="grid cats">
        ${cats.map((c) => `
          <a class="card cat" href="#/inventory?cat=${c.c}">
            <div class="cat-icon">${ICON[c.c]}</div>
            <div><div class="cat-name" style="color:var(--text)">${esc(catLabel(c.c))}</div>
            <div class="cat-meta">${fmtN(c.items)} items · ${fmtN(c.units)} units${c.flags ? ` · <span style="color:var(--low)">${c.flags} need attention</span>` : ''}</div></div>
          </a>`).join('')}
      </div>
      <div class="grid two">
        <div class="card">
          <div class="card-head"><h2>Needs attention</h2><a href="#/inventory?status=attention">View all</a></div>
          ${attention.length ? `<ul class="list">${attention.slice(0, 7).map((i) => `
            <li class="clickable" data-item="${esc(i.id)}">
              <div class="grow"><div class="title">${esc(i.name)}</div><div class="sub">${esc(i.sku)} · reorder at ${fmtN(i.reorder_level)}</div></div>
              <div class="num">${fmtN(i.on_hand)} <span class="sub">${esc(i.unit)}</span></div>${statusBadge(i)}
            </li>`).join('')}</ul>` : '<div class="empty"><strong>All good</strong>Every item is above its reorder level.</div>'}
        </div>
        <div class="card">
          <div class="card-head"><h2>Recent activity</h2><a href="#/history">View all</a></div>
          ${recent.length ? `<ul class="list">${recent.map((m) => `
            <li class="clickable" data-item="${esc(m.item_id)}">
              <div class="grow"><div class="title">${esc(m.item ? m.item.name : 'Unknown item')}</div>
              <div class="sub">${esc(typeLabel(m.type))}${m.reference ? ' · ' + esc(m.reference) : ''}${m.reason && m.type !== 'reversal' ? ' · ' + esc(m.reason) : ''} · ${fmtRel(m.created_at)}</div></div>
              <div class="num">${signed(m.qty_change)}</div>
            </li>`).join('')}</ul>` : '<div class="empty">No activity yet.</div>'}
        </div>
      </div>`;
    $$('[data-item]', view).forEach((li) => (li.onclick = () => openItem(li.dataset.item)));
  }

  // ------------------------------------------------------------ Inventory
  async function viewInventory(view, params, isStale) {
    const stock = await store.listStock();
    if (isStale()) return;
    const f = { q: '', cat: params.get('cat') || '', status: params.get('status') || '', archived: false };

    view.innerHTML = pageHead('Inventory', 'Every item and how many are on hand right now',
      `<a class="btn" href="#/import">${ICON.upload}Import</a><button class="btn primary" id="add-item">${ICON.plus}Add item</button>`) + `
      <div class="card">
        <div class="toolbar">
          <div class="search">${ICON.search}<input class="input" id="q" placeholder="Search name, code or model…"></div>
          <div class="seg" id="cat">
            <button data-v="">All</button>${Object.entries(L.CATEGORIES).map(([k, v]) => `<button data-v="${k}">${esc(v)}</button>`).join('')}
          </div>
          <select class="select" id="status">
            <option value="">All statuses</option><option value="attention">Needs attention</option>
            <option value="low">Low stock</option><option value="out">Out of stock</option><option value="ok">In stock</option>
          </select>
          <label class="check"><input type="checkbox" id="arch"> Show archived</label>
          <span class="spacer"></span>
          <span id="count" style="color:var(--text-3);font-size:13px"></span>
          <button class="btn sm" id="export">${ICON.download}Export</button>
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
        const hay = [i.name, i.sku, i.model_number, i.notes].join(' ').toLowerCase();
        return terms.every((t) => hay.includes(t));
      });
    };
    const draw = () => {
      $$('#cat button').forEach((b) => b.classList.toggle('on', b.dataset.v === f.cat));
      const rows = filtered();
      $('#count').textContent = `${rows.length} item${rows.length === 1 ? '' : 's'}`;
      $('#rows').innerHTML = rows.length ? rows.map((i) => `
        <tr class="clickable" data-id="${esc(i.id)}">
          <td><div class="main-line">${esc(i.name)}</div><div class="sub-line"><span class="mono">${esc(i.sku)}</span>${i.model_number ? ' · ' + esc(i.model_number) : ''}</div></td>
          <td>${esc(catLabel(i.category))}</td>
          <td class="num"><b>${fmtN(i.on_hand)}</b> <span class="sub-line">${esc(i.unit)}</span></td>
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
    $('#add-item').onclick = () => openItemForm();
    $('#export').onclick = () => download(`inventory-${new Date().toISOString().slice(0, 10)}.csv`, L.toCSV(filtered(), [
      { label: 'Item code', value: 'sku' }, { label: 'Name', value: 'name' },
      { label: 'Category', value: (i) => catLabel(i.category) }, { label: 'Model number', value: 'model_number' },
      { label: 'Unit', value: 'unit' }, { label: 'On hand', value: 'on_hand' }, { label: 'Reorder level', value: 'reorder_level' },
      { label: 'Status', value: (i) => i.is_active ? STATUS_LABEL[i.status] : 'Archived' },
      { label: 'Last activity', value: (i) => i.last_movement_at ? fmtDate(i.last_movement_at) : '' },
    ]));
    draw();
    if (params.get('add')) { history.replaceState(null, '', '#/inventory'); openItemForm(); }
  }

  function itemFields(i, isNew) {
    i = i || {};
    const opt = (v, l, sel) => `<option value="${esc(v)}" ${sel ? 'selected' : ''}>${esc(l)}</option>`;
    return `
      <div class="field-row">
        <div class="field"><label>Item code (SKU) ${isNew ? '<span class="req">*</span>' : ''}</label>
          <input class="input mono" name="sku" value="${esc(i.sku)}" ${isNew ? '' : 'disabled'} placeholder="e.g. KB-K120">
          ${isNew ? '<span class="hint">A short unique code. Cannot be changed later.</span>' : ''}</div>
        <div class="field"><label>Category <span class="req">*</span></label>
          <select class="select" name="category">${isNew && !i.category ? '<option value="">Choose…</option>' : ''}${Object.entries(L.CATEGORIES).map(([k, v]) => opt(k, v, i.category === k)).join('')}</select></div>
      </div>
      <div class="field"><label>Item name <span class="req">*</span></label><input class="input" name="name" value="${esc(i.name)}" placeholder="e.g. Mechanical keyboard"></div>
      <div class="field-row">
        <div class="field"><label>Model number</label><input class="input" name="model_number" value="${esc(i.model_number)}" placeholder="Optional"></div>
        <div class="field"><label>Unit</label><input class="input" name="unit" list="units" value="${esc(i.unit || 'pcs')}">
          <datalist id="units">${L.UNITS.map((u) => `<option value="${u}">`).join('')}</datalist></div>
      </div>
      <div class="field-row">
        ${isNew ? `<div class="field"><label>Opening stock (day 0)</label><input class="input" name="opening_qty" type="number" min="0" step="1" inputmode="numeric" placeholder="0"><span class="hint">How many you have right now.</span></div>` : ''}
        <div class="field"><label>Reorder level</label><input class="input" name="reorder_level" type="number" min="0" step="1" inputmode="numeric" value="${esc(i.reorder_level != null ? i.reorder_level : '')}" placeholder="0"><span class="hint">Flag as low stock at or below this.</span></div>
      </div>
      <div class="field" style="margin-bottom:0"><label>Notes</label><input class="input" name="notes" value="${esc(i.notes)}" placeholder="Optional"></div>`;
  }

  function openItemForm() {
    openModal({
      title: 'Add item', body: itemFields(null, true), submitLabel: 'Add item',
      onSubmit: async (fd) => {
        const item = await store.createItem(Object.fromEntries(fd));
        toast(`Added ${item.name}`);
        refresh();
      },
    });
  }

  // ------------------------------------------------------------ Item drawer
  let closeDrawer = null;
  async function openItem(id) {
    const [stock, moves] = await Promise.all([store.listStock(), store.listMovements({ itemId: id, limit: 50 })]);
    const i = stock.find((x) => x.id === id);
    if (!i) return toast('Item not found', 'error');
    if (closeDrawer) closeDrawer();
    const ov = document.createElement('div'); ov.className = 'overlay';
    const d = document.createElement('aside'); d.className = 'drawer';
    d.innerHTML = `
      <div class="drawer-head">
        <div><h2 style="font-size:18px">${esc(i.name)}</h2><div style="color:var(--text-3);font-size:13px"><span class="mono">${esc(i.sku)}</span>${i.model_number ? ' · ' + esc(i.model_number) : ''} · ${esc(catLabel(i.category))}</div></div>
        <button class="icon-btn" data-close aria-label="Close">${ICON.x}</button>
      </div>
      <div class="drawer-body">
        <div class="big-stock"><span class="n">${fmtN(i.on_hand)}</span><span style="color:var(--text-3)">${esc(i.unit)} on hand</span><span style="margin-left:auto">${statusBadge(i)}</span></div>
        <div class="row-actions">
          ${i.is_active ? `<a class="btn primary" href="#/out?item=${encodeURIComponent(i.id)}">${ICON.out}Stock out</a><a class="btn" href="#/in?item=${encodeURIComponent(i.id)}">${ICON.in}Stock in</a>` : ''}
          <button class="btn" id="edit">Edit</button>
          <button class="btn ${i.is_active ? 'danger' : ''}" id="arch">${i.is_active ? 'Archive' : 'Restore'}</button>
        </div>
        <div class="meta-grid">
          <div><div class="k">Reorder level</div><div class="v">${fmtN(i.reorder_level)} ${esc(i.unit)}</div></div>
          <div><div class="k">Last activity</div><div class="v">${fmtDate(i.last_movement_at)}</div></div>
          <div><div class="k">Added</div><div class="v">${fmtDay(i.created_at)}</div></div>
          <div><div class="k">Notes</div><div class="v">${esc(i.notes || '—')}</div></div>
        </div>
        ${i.is_active ? `
        <div class="section-title">Correct stock after a physical count</div>
        <form class="inline-form" id="adjust" novalidate>
          <input class="input" name="quantity" type="number" min="0" step="1" inputmode="numeric" placeholder="Counted qty" style="width:130px">
          <input class="input" name="note" placeholder="Note (optional)" style="flex:1;min-width:140px">
          <button class="btn" type="submit">Save count</button>
          <div class="hint" style="width:100%;font-size:12px;color:var(--text-3)">Enter what you actually counted. The difference is recorded as an adjustment.</div>
        </form>` : ''}
        <div class="section-title">History</div>
        ${moves.length ? `<div class="card"><ul class="list">${moves.map((m) => `
          <li><div class="grow"><div class="title" style="font-weight:500">${esc(typeLabel(m.type))}${m.reference ? ` · <span class="mono">${esc(m.reference)}</span>` : ''}</div>
            <div class="sub">${fmtDate(m.created_at)}${m.reason ? ' · ' + esc(m.reason) : ''}${m.note ? ' · ' + esc(m.note) : ''}${m.created_by_email ? ' · ' + esc(who(m.created_by_email)) : ''}</div></div>
            <div class="num">${signed(m.qty_change)}<div class="sub" style="font-weight:400">bal ${fmtN(m.balance_after)}</div></div></li>`).join('')}</ul></div>`
          : '<div class="empty card">No entries yet. Use Stock in to add the first stock.</div>'}
      </div>`;
    document.body.append(ov, d);
    const close = () => { ov.remove(); d.remove(); openLayers = openLayers.filter((f) => f !== close); closeDrawer = null; };
    closeDrawer = close;
    openLayers.push(close);
    ov.onclick = close;
    $('[data-close]', d).onclick = close;
    $$('a.btn', d).forEach((a) => a.addEventListener('click', close));

    $('#edit', d).onclick = () => openModal({
      title: 'Edit item', body: itemFields(i, false), submitLabel: 'Save changes',
      onSubmit: async (fd) => {
        await store.updateItem(i.id, { ...Object.fromEntries(fd), is_active: i.is_active });
        toast('Item updated'); refresh(); openItem(i.id);
      },
    });
    $('#arch', d).onclick = () => i.is_active
      ? confirmModal(`Archive ${i.name}?`, 'Archived items are hidden from lists and cannot be moved in or out. History is kept and you can restore it any time.', 'Archive', 'out-btn',
        async () => { await store.updateItem(i.id, { ...i, is_active: false }); toast('Item archived'); refresh(); openItem(i.id); })
      : store.updateItem(i.id, { ...i, is_active: true }).then(() => { toast('Item restored'); refresh(); openItem(i.id); }, (e) => toast(e.message, 'error'));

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
  function mountPicker(host, items, initial, onChange) {
    let selected = initial;
    const hay = (i) => [i.name, i.sku, i.model_number, catLabel(i.category)].join(' ').toLowerCase();
    function render() {
      if (selected) {
        host.innerHTML = `<div class="picked"><div><div class="title">${esc(selected.name)}</div>
          <div class="sub"><span class="mono">${esc(selected.sku)}</span>${selected.model_number ? ' · ' + esc(selected.model_number) : ''} · ${esc(catLabel(selected.category))}</div></div>
          <button type="button" class="btn sm">Change</button></div>`;
        $('button', host).onclick = () => { selected = null; onChange(null); render(); $('input', host).focus(); };
        return;
      }
      host.innerHTML = `<div class="picker"><div class="search">${ICON.search}<input class="input" style="width:100%" placeholder="Search by name, code or model…" aria-label="Item"></div><ul class="picker-list" hidden></ul></div>`;
      const input = $('input', host), list = $('ul', host);
      let matches = [], hl = 0;
      const show = () => {
        const terms = input.value.toLowerCase().split(/\s+/).filter(Boolean);
        matches = items.filter((i) => terms.every((t) => hay(i).includes(t))).slice(0, 50);
        hl = Math.min(hl, Math.max(matches.length - 1, 0));
        list.innerHTML = matches.length ? matches.map((i, n) => `
          <li data-n="${n}" class="${n === hl ? 'hl' : ''}"><div><div>${esc(i.name)}</div><div class="sub"><span class="mono">${esc(i.sku)}</span>${i.model_number ? ' · ' + esc(i.model_number) : ''}</div></div>
          <div class="stock">${fmtN(i.on_hand)} <span class="sub">${esc(i.unit)}</span></div></li>`).join('')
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

  // ------------------------------------------------------------ Stock in / out
  async function viewMovement(view, params, isStale, type) {
    const [stock, recent] = await Promise.all([store.listStock(), store.listMovements({ type, limit: 8 })]);
    if (isStale()) return;
    const isOut = type === 'out';
    const items = stock.filter((i) => i.is_active);
    let selected = items.find((i) => i.id === params.get('item')) || null;
    const reasons = isOut ? L.OUT_REASONS : L.IN_REASONS;

    view.innerHTML = pageHead(isOut ? 'Stock out' : 'Stock in',
      isOut ? 'Record items leaving the warehouse' : 'Record new stock arriving in the warehouse') + `
      <div class="entry-layout">
        <form class="card card-pad" id="mv" novalidate autocomplete="off">
          <div class="form-error" id="mv-err"></div>
          <div class="field"><label>Item <span class="req">*</span></label><div id="picker"></div></div>
          <div id="avail"></div>
          <div class="field"><label for="qty">Quantity <span class="req">*</span></label>
            <input class="input big" id="qty" name="quantity" type="number" inputmode="numeric" min="1" step="1" placeholder="0"></div>
          <div class="field-row">
            <div class="field"><label for="reason">Reason ${isOut ? '<span class="req">*</span>' : ''}</label>
              <select class="select" id="reason" name="reason">${isOut ? '<option value="">Choose a reason…</option>' : ''}${reasons.map((r) => `<option>${esc(r)}</option>`).join('')}</select></div>
            <div class="field"><label for="ref">${isOut ? 'Order number' : 'PO / invoice number'} <span class="req" id="ref-req" hidden>*</span></label>
              <input class="input" id="ref" name="reference" placeholder="${isOut ? 'e.g. ORD-10452' : 'Optional'}">
              ${isOut ? '<span class="hint">Required for customer orders.</span>' : ''}</div>
          </div>
          <div class="field"><label for="note">Note</label><input class="input" id="note" name="note" placeholder="Optional — anything worth remembering"></div>
          <button class="btn block ${isOut ? 'out-btn' : 'in-btn'}" type="submit">${isOut ? ICON.out + 'Record stock out' : ICON.in + 'Record stock in'}</button>
        </form>
        <div class="card">
          <div class="card-head"><h2>Recent ${isOut ? 'stock out' : 'stock in'}</h2><a href="#/history?type=${type}">View all</a></div>
          ${recent.length ? `<ul class="list">${recent.map((m) => `
            <li><div class="grow"><div class="title">${esc(m.item ? m.item.name : '')}</div>
              <div class="sub">${m.reference ? `<span class="mono">${esc(m.reference)}</span> · ` : ''}${esc(m.reason || '')} · ${fmtRel(m.created_at)}</div></div>
              <div class="num">${signed(m.qty_change)}</div></li>`).join('')}</ul>`
            : '<div class="empty">Nothing recorded yet.</div>'}
        </div>
      </div>`;

    const form = $('#mv'), qty = $('#qty'), reason = $('#reason'), avail = $('#avail');
    const updateAvail = () => {
      if (!selected) { avail.innerHTML = ''; return; }
      const q = parseInt(qty.value, 10) || 0;
      const after = selected.on_hand + (isOut ? -q : q);
      avail.innerHTML = `<div class="avail">
        <div><div class="label">Available now</div><div class="val">${fmtN(selected.on_hand)} ${esc(selected.unit)}</div></div>
        <div style="text-align:right"><div class="label">After this entry</div>
        <div class="val after ${after < 0 ? 'bad' : ''}">${after < 0 ? 'Not enough stock' : fmtN(after) + ' ' + esc(selected.unit)}</div></div></div>`;
    };
    mountPicker($('#picker'), items, selected, (i) => { selected = i; updateAvail(); if (i) qty.focus(); });
    qty.oninput = updateAvail;
    reason.onchange = () => { const r = $('#ref-req'); if (r) r.hidden = reason.value !== L.ORDER_REQUIRED_REASON; };
    reason.onchange();
    updateAvail();

    form.onsubmit = async (e) => {
      e.preventDefault();
      const err = $('#mv-err'); err.textContent = '';
      if (!selected) { err.textContent = 'Please choose an item.'; return; }
      const btn = $('button[type=submit]', form); btn.disabled = true;
      try {
        const fd = new FormData(form);
        const m = await store.recordMovement({
          item_id: selected.id, type, quantity: fd.get('quantity'),
          reason: fd.get('reason'), reference: fd.get('reference'), note: fd.get('note'),
        });
        toast(`Saved · ${selected.name}: ${fmtN(Math.abs(m.qty_change))} ${isOut ? 'out' : 'in'}, ${fmtN(m.balance_after)} ${selected.unit} left`);
        if (params.get('item')) location.hash = '#/' + type; else refresh();
      } catch (ex) { err.textContent = ex.message; btn.disabled = false; }
    };
  }

  // ------------------------------------------------------------ History
  async function viewHistory(view, params, isStale) {
    const f = { q: '', type: params.get('type') || '', from: '', to: '' };
    view.innerHTML = pageHead('History', 'Every stock entry ever made. Entries cannot be edited — use Reverse to undo a mistake.') + `
      <div class="card">
        <div class="toolbar">
          <div class="search">${ICON.search}<input class="input" id="q" placeholder="Search item, order no., reason…"></div>
          <select class="select" id="type"><option value="">All entry types</option>${Object.entries(L.TYPES).map(([k, v]) => `<option value="${k}">${esc(v)}</option>`).join('')}</select>
          <input class="input" type="date" id="from" title="From date"> <span style="color:var(--text-3)">to</span> <input class="input" type="date" id="to" title="To date">
          <span class="spacer"></span><span id="count" style="color:var(--text-3);font-size:13px"></span>
          <button class="btn sm" id="export">${ICON.download}Export</button>
        </div>
        <div class="table-wrap"><table>
          <thead><tr><th>When</th><th>Item</th><th>Type</th><th class="num">Change</th><th class="num">Balance</th><th>Reason</th><th>Order / ref.</th><th>By</th><th></th></tr></thead>
          <tbody id="rows"><tr><td colspan="9"><div class="empty">Loading…</div></td></tr></tbody>
        </table></div>
      </div>`;
    $('#type').value = f.type;
    let list = [], reversed = new Set();

    const filtered = () => {
      const terms = f.q.toLowerCase().split(/\s+/).filter(Boolean);
      return list.filter((m) => {
        const hay = [m.item && m.item.name, m.item && m.item.sku, m.reason, m.reference, m.note, m.created_by_email, '#' + m.id].join(' ').toLowerCase();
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
          <td><div class="main-line">${esc(m.item ? m.item.name : '')}</div><div class="sub-line mono">${esc(m.item ? m.item.sku : '')}</div></td>
          <td>${typeBadge(m.type)}${isRev ? '<div class="sub-line">Reversed</div>' : ''}</td>
          <td class="num">${signed(m.qty_change)}</td>
          <td class="num">${fmtN(m.balance_after)}</td>
          <td class="wrap">${esc(m.reason || '')}${m.note ? `<div class="sub-line">${esc(m.note)}</div>` : ''}</td>
          <td class="mono">${esc(m.reference || '')}</td>
          <td style="color:var(--text-3)" title="${esc(m.created_by_email || '')}">${esc(who(m.created_by_email))}</td>
          <td>${m.type !== 'reversal' && !isRev ? `<button class="btn sm" data-rev="${m.id}">Reverse</button>` : ''}</td>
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
      const data = await store.listMovements(opts);
      if (isStale()) return;
      list = data;
      reversed = new Set(list.map((m) => m.reverses_id).filter(Boolean));
      if (store.mode === 'demo') reversed = new Set((await store.listMovements({ type: 'reversal' })).map((m) => m.reverses_id));
      draw();
    };
    $('#q').oninput = (e) => { f.q = e.target.value; draw(); };
    $('#type').onchange = (e) => { f.type = e.target.value; load(); };
    $('#from').onchange = (e) => { f.from = e.target.value; load(); };
    $('#to').onchange = (e) => { f.to = e.target.value; load(); };
    $('#export').onclick = () => download(`stock-history-${new Date().toISOString().slice(0, 10)}.csv`, L.toCSV(filtered(), [
      { label: 'Entry #', value: 'id' }, { label: 'Date', value: (m) => fmtDate(m.created_at) },
      { label: 'Item code', value: (m) => m.item && m.item.sku }, { label: 'Item', value: (m) => m.item && m.item.name },
      { label: 'Type', value: (m) => typeLabel(m.type) }, { label: 'Change', value: 'qty_change' }, { label: 'Balance after', value: 'balance_after' },
      { label: 'Reason', value: 'reason' }, { label: 'Order / reference', value: 'reference' }, { label: 'Note', value: 'note' },
      { label: 'By', value: 'created_by_email' }, { label: 'Reverses entry #', value: 'reverses_id' },
    ]));
    await load();
  }

  // ------------------------------------------------------------ Import
  async function viewImport(view, params, isStale) {
    const stock = await store.listStock();
    if (isStale()) return;
    const existing = new Set(stock.map((i) => i.sku.toLowerCase()));
    view.innerHTML = pageHead('Import items', 'Set up all your items and their day-0 stock in one go from a spreadsheet') + `
      <div class="steps">
        <div class="card step"><div class="n">1</div><h3>Download the template</h3><p>A ready-made sheet with the right columns and three example rows.</p>
          <button class="btn sm" id="tpl">${ICON.download}Download template</button></div>
        <div class="card step"><div class="n">2</div><h3>Fill it in</h3><p>One row per item. Category is Devices, Print material or Consumables. <b>opening_qty</b> is how many you have today. Save as CSV.</p></div>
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
      root.innerHTML = `<div class="login"><div class="card"><h1>Can't connect</h1><p>${esc(e.message)}</p><button class="btn primary" onclick="location.reload()">Try again</button></div></div>`;
      return;
    }
    window.addEventListener('hashchange', route);
    if (!user) return renderLogin();
    renderShell();
    route();
  }
  boot();
})();
