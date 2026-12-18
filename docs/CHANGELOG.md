# Change log

Newest first. Database changes list the migration that applies them to the live project.

## 2026-12-18
- **Stock calculations on hold** (migration `018_inventory_hold`, switched on live). The physical stock count
  isn't in yet, so: everyone sees a notice under each page title; orders follow ShipStation (an order ShipStation
  no longer lists as awaiting shows as *Shipped in ShipStation* under **Packed or shipped**, and leaves To pack,
  Ship now, the Dashboard and the daily Slack message); the weekly low-stock Slack post is skipped. Admins turn
  it back on in **Settings → Stock calculations** once the physical stock is entered.

## 2026-12-16
- **Shared view-only links** (migration `017_shared_view_links`). A view-only link now works for any number of
  people at once (for demos and the hackathon submission), for a time the admin picks (1, 5, 12 or 24 hours, or
  3 days; 5 by default), until it expires or is revoked. Ship-to names, addresses and phone numbers are left out
  unless the admin ticks **Include ship-to details**. Viewers can't download anything: Export is hidden in view
  mode. The Team page shows whether each link is shared, whether it has ship-to details, and how often it was
  opened. Links made before this stay single-use.
- **Weekly low-stock message with "Mark as ordered"** (migration `016_reorders`, new server function
  `slack-actions`, Monday cron job). Mondays 10:05 IST the Slack bot lists items that are low or out of stock and
  not on order; **Mark as ordered** (with **Undo**) records who ordered it, and the item stays off the list until
  stock is inwarded or 3 weeks pass. The app shows an **On order** badge and filter, and people with Inward
  permission can mark or clear it from the item panel.
- **Automatic ShipStation sync every 6 hours and a daily Slack "orders to ship" message** (migration
  `014_scheduled_sync`, new server function `scheduled-sync`, scheduler in `supabase/cron.sql`). Orders should
  ship 10 days before the event: the Orders page shows each Hack Day pack's **ship-by** date, a **Ship now**
  badge and filter, and when the automatic sync last ran. Weekdays at 10:00 IST Slack gets the orders that need
  shipping, cancelled events and orders ShipStation no longer lists but the app hasn't packed (needs the
  `SLACK_WEBHOOK_URL` secret).
- **Dashboard number cards are clickable**: Items tracked, Units in stock, Low stock and Out of stock open
  Inventory with the matching filter (new *Has stock on hand* filter for Units in stock).
- **Disposable view-only links** (migration `013_view_links`). Admins create a link on the Team page and copy
  it; the first browser to open it can look around everything (including ship-to addresses, but not the team
  list or photos) without an account and can't change anything. It works once and expires 1 hour after it
  was created; admins see the live links with minutes left and can **revoke** any of them early. Only
  fingerprints of links are stored.
- ShipStation sync went live (PR #1 merged, `shipstation-sync` deployed, migration 012 applied).

## 2026-12-15
- **Sync from ShipStation and Hack Day event dates** (migration `012_order_event_dates`, new Edge Function
  `shipstation-sync`). Orders page: pull open orders from the ShipStation API (same rules as the CSV import),
  see each Hack Day pack's event date from OHQ with a **Moved** badge, a red **Event cancelled** badge when
  the event is cancelled in OHQ, and an *Event moved or cancelled* filter, and (admins, switched off until
  `SHIPSTATION_ALLOW_WRITES=true`) note moved dates in ShipStation's Custom Field 1, 2 or 3 without
  overwriting anything, at most 10 orders per run so a run always finishes within Supabase's 150-second
  request limit. Needs the ShipStation API key as Supabase secrets.

## 2026-12-14
- **Security fixes from the audit** (migration `011_audit_fixes`): editing a deactivated person on the Team page
  no longer quietly re-enables their database access; deleting orders is admin-only (it used to follow the
  product-list permission); spreadsheet exports also neutralise values starting with a tab or line break.
- **Security audit** with Cloudflare's security-audit skill: 0 critical or high, 1 medium (weak temporary
  passwords), 5 low (3 new). Added a draft **`THREAT-MODEL.md`** for owners to review. No code change yet.
- **Products page: category filter.** A dropdown next to the search shows each category with its product count. It works with search and the In inventory / All views, is hidden on Dormant (no category yet), and can be linked to directly (`#/products?cat=swag`). No database change.
- Live database had been paused by Supabase (free plan, about a week of no activity); restored on 2026-12-10 with all data intact.

## 2026-11-25 (later)
- **One field instead of two: Category.** Kind was removed from the app (forms, Inventory filter, import,
  export, lists) because nothing depended on it and it caused confusion. Migration `010_one_category_field`.
  Old kind values stay in the database, unused.
- **Five categories:** Partner prizes, Print material, **Partner swag** (new, incl. partner stickers),
  **Other consumables** (renamed from Consumables), Event supplies. The item form explains what goes in each.
- Dashboard has a fifth category card (wraps to 3 per row on medium screens). Import template has one example
  row per category.

## 2026-11-25
- **Item code (SKU) can now be edited** (migration `009_item_permissions`). It must stay unique and the app
  asks for confirmation. Past entries stay with the item; the product list and order SKU matches follow the new
  code, so imported orders keep matching.
- **Kind is now a dropdown that always shows every option**, plus *Something else…* for a custom kind
  (Print material keeps its fixed list). Before, it was a type-in box whose suggestions only showed what
  matched the current text, so it looked impossible to change.
- **Item permissions split:** "Add / edit / archive items, import" is now three ticks: *Add items, import
  items*, *Edit item details and photos*, *Archive / restore items*. Everyone who had the old one has all three.
- **Admins can always do everything**, enforced by the database; their ticks are locked on the Team screen.

## 2026-11-20 (evening)
- **New look: "MLH colours" is the default** (MLH red/blue/yellow stripe, blue active menu, red main
  buttons, coloured dashboard cards), picked from three theme previews.
- **Dark theme ("Night Shift")** available as the alternative: **Settings → Appearance** (MLH colours,
  Dark, or Match my device) or the **sun/moon button** next to your name in the sidebar. Saved on each
  device, so every person chooses their own. No database change.
  (Briefly, dark was the default; changed the same evening at the product owner's request.)
- **Favicon restored** to the original black square with a white box outline (the red parcel icon from
  2026-11-19 is gone). Icon links carry `?v=2` so browsers pick up the change.
- Sidebar label under the logo now reads **APAC Inventory**.

## 2026-11-20 (later)
- **Ship-to details on orders** (migration `008_order_addresses`): name, address, city, state, PIN and
  phone are imported from the ShipStation CSV and shown at the top of each order and on the packing
  screens, with a *Copy address* button for writing labels. Only people with Packing & shipping can
  see them. Uploading a file again fills in addresses for orders imported earlier (lines unchanged).
  Orders list shows the recipient and can be searched by name or city.
- **Dashboard shows pending orders** instead of recent activity: imported orders not fully packed,
  oldest first, units still to pack, SKUs waiting to be matched, and a *Pack all* button that opens
  the multi-order packing screen. Clicking an order opens it.
- **Item history is hidden by default:** the item panel has a *Show history* button; entries load only
  when pressed. The full activity log stays on the History page.

## 2026-11-20
- **Bulk actions on Orders:** tick several orders (or select all) to **Pack selected** or **Delete**.
- **Packing several orders:** arrows and numbered dots to move between orders, a combined pick list
  (total to pick per item, stock on hand, shortages, lines not ready). After packing one order it
  moves on to the next.
- **Orders from ShipStation** (migration `007_orders`): CSV import with automatic column detection and
  an India-only filter; order details (requested vs. packed); SKU matching that is remembered;
  cancel / reopen; admin delete; Packing & shipping linked to orders; order numbers link to the order
  everywhere.
- **Phone layout:** Menu button with labelled pages; tables turn into cards; nothing scrolls sideways.
- **Photo compression** (migration `006_small_photos`): photos shrink to max 800 px and about 60 KB
  before upload; storage refuses anything over 200 KB.

## 2026-11-19
- **Item photos** (migration `005_item_photos`): add / change / remove (Admins, Managers), full-size
  view, thumbnails in Inventory.
- Any product name opens its details (Products, Inventory, History, Dashboard); dormant products open a
  details window.
- Products page shows set-up products by default; admins can list dormant ones.
- MLH logo links to the dashboard.
- **Users, roles and permissions** (migration `004`): Team page, permission matrix, per-person tweaks,
  temporary passwords, deactivation, `admin-users` edge function.
- **Product list** (migration `003`): global SKU list (303 products, apparel removed); category and
  kind required the first time a product gets stock; admins remove / upload, everyone else can add.
- **Operations flows** (migration `002`): Partner prizes and Event supplies categories; kinds; Inward
  (purchase order / return order / event return), Packing & shipping, Scrap as separate multi-item
  flows; only admins can reverse.
- MLH logo and shipping favicon; deployed on Vercel + Supabase.
- First version: ledger-based stock, dashboard, inventory, history, CSV import/export, demo mode.
