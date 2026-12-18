# Maintainer handbook

Everything needed to pick this project up again later: what it is, how the live system is wired,
how the stock logic works, why things were built the way they were, and how to change it safely.
For day-to-day use of the app, see the [README](../README.md). For what changed and when, see the
[change log](CHANGELOG.md).

---

## 1. What this is

A lean warehouse inventory tool for the **MLH APAC warehouse (India)**. It tracks what is on the
shelves, what goes out for each order, what comes back from events, and what gets scrapped.
It is used by non-technical operations staff, on desktop and on phones.

What it deliberately does **not** do (decided by the product owner):

- **Shipping status and tracking IDs** stay in ShipStation. This app only records *which stock went
  to which order*.
- **Cost / spend** is not tracked.
- **No direct ShipStation API connection** (yet). Orders come in by CSV export so nothing in this app
  can affect ShipStation. A read-only sync can be added later (see section 10).

UI principles from the product owner: **lean and uncluttered**. Show what needs action up front
(pending orders, low stock); keep detail (stock history, entry-by-entry activity) one click away
rather than on screen by default.

### Screens at a glance

| Screen | What it shows |
|---|---|
| Dashboard | Stock totals, low / out of stock (the four number cards open Inventory filtered to match: all items, *Has stock on hand*, *Low stock*, *Out of stock*), today's totals, categories, **pending orders** (imported orders not yet fully packed, oldest first, with a *Pack all* button), items needing attention, event supplies out at events. No activity feed: that lives on History. |
| Inventory | Every item with stock on hand. Clicking an item opens its panel: photo, stock, actions, physical count. Its **stock history is hidden behind a Show history button** and only loaded when pressed (latest 50 entries; the History page has everything). |
| Products | Set-up products, filterable by category (`?cat=` in the link; hidden on Dormant, which have no category yet); admins can switch to dormant ones. |
| Orders | Imported ShipStation orders (search by order, event, recipient name or city), tick boxes for bulk Pack / Delete, order details with the **Ship to** block. |
| Packing & shipping / Inward / Scrap | Multi-item entry forms (Packing can be linked to one or several orders). |
| History | Every entry ever made, filters, export, admin reversal. |
| Import items, Team | Day-0 spreadsheet import; users and permissions (admins). |
| Settings | **Appearance**: MLH colours (default), Dark, or Match my device. Saved per device, so everyone chooses their own. A sun/moon button next to your name in the sidebar flips light/dark in one click. |

### Appearance (themes)

- Two looks share one stylesheet (both chosen by the product owner on 2026-11-20):
  - **MLH colours** ("MLH Bold", the **default**, `data-theme="light"`): the `:root` colour variables plus a
    block scoped to `html:not([data-theme="dark"])` — red/blue/yellow stripe across the top, blue active menu
    item, red main buttons, coloured top edges on the dashboard number cards, uppercase table headers.
  - **Dark** ("Night Shift", `data-theme="dark"`): overrides under `html[data-theme="dark"]`.
  Every colour should come from the `--` variables so both themes stay correct; if you hard-code a colour,
  add a dark override next to the dark block.
- The choice is stored in the browser (`localStorage` key `apac-theme`: `light` | `dark` | `system`; nothing
  saved = `light`). Nothing is stored in the database. A tiny script in `index.html` applies it before the
  page draws (no flash); `applyTheme()` in `app.js` applies it when changed (Settings or the sidebar
  sun/moon button) and follows the device if *Match my device*.
- In dark mode the MLH logo sits on a small white tile because its lettering is black.

## 2. The live system

| Piece | Where | Notes |
|---|---|---|
| Website | https://apacinventory.vercel.app | Vercel project `apac_inventory` (team "moleculeshot"). Auto-deploys every push to `main`. |
| Code | GitHub `prabhatnegione-maker/APAC-MLH-INVENTORY`, branch `main` | The older repo `MLH-APAC-Inventory` is **not** used. |
| Database, logins, photos | Supabase project `warehouse-inventory` (ref `jycrhomjigeyyhfwrklx`, region ap-south-1 / Mumbai) | Free plan. |
| Server function | Supabase Edge Function `admin-users` | Creates logins, resets passwords, deactivates users (uses the secret service key server-side only). |
| Server function | Supabase Edge Function `shipstation-sync` | Pulls orders from ShipStation, checks Hack Day event dates in OHQ, and (admins, when enabled) notes moved dates in ShipStation. Secrets: `SHIPSTATION_API_KEY`, `SHIPSTATION_API_SECRET`, optional `SHIPSTATION_ALLOW_WRITES=true`. Deploy: `supabase functions deploy shipstation-sync`. |
| Settings | `js/config.js` | Supabase URL + **publishable** key (safe to be public), company name, logo. |

- The **publishable/anon key** in `js/config.js` is meant to be public. Security comes from the database
  rules (row level security + permission checks in every function). **Never** put the
  `service_role` / secret key in the website.
- The first admin is the product owner's MLH account. Further users are added from the **Team** page.
- Free-plan Supabase pauses after about a week with no activity; click **Restore** in the dashboard,
  no data is lost.

## 3. How the code is organised

No build step. Plain HTML, CSS and JavaScript, served as static files.

```
index.html                    loads everything
css/styles.css                all styling (light colours in :root, dark theme block, phone layouts at the bottom)
js/config.js                  settings (keys, name, logo)
js/logic.js                   the inventory rules in JavaScript: used by demo mode and for instant
                              form checks. Mirrors the database rules.
js/store.js                   data layer with two interchangeable stores:
                                LocalStore    — demo mode, saves in the browser (no keys in config)
                                SupabaseStore — live mode, talks to Supabase
js/app.js                     every screen, form and button
assets/                       logo, favicon (black rounded square with a white box outline; favicon.ico at the root.
                              If you change it, bump the ?v= number on the icon links in index.html)
supabase/schema.sql           the complete database for a FRESH install
supabase/migrations/NNN_*.sql upgrades for an existing database (run in order)
supabase/seed_products.sql    the global product list (303 SKUs, apparel removed)
supabase/functions/admin-users  edge function for user management
supabase/functions/shipstation-sync  edge function: ShipStation API import, OHQ event dates, custom-field notes
supabase/functions/_shared/shipstation-ohq  ShipStation + OHQ code shared by the function and the tests
tests/                        automated checks (see section 8)
docs/                         this handbook and the change log
```

**Golden rule:** every stock rule lives in the **database** (`schema.sql` functions). `logic.js` repeats
the same rules so demo mode works and forms can warn early, but the database is what enforces them.
If you change a rule, change it in both places and in the tests.

## 4. How stock works (the "brain")

Stock is never typed in. Every change is an **entry** in an append-only ledger (`movements`):

| Type | Effect | Required |
|---|---|---|
| `opening` | + | once per item (day 0) |
| `inward` | + | source: Purchase order / Return order / Event return / Other; PO / return number for the first two |
| `ship` | − | order number (or a linked imported order) |
| `scrap` | − | reason |
| `adjust` | ± difference | the counted quantity (physical count) |
| `reversal` | opposite of the original | admin only, with a note |

- **Stock on hand = sum of all entries** for the item (view `stock_levels`).
- **Out at events** (event supplies only) = shipped − event returns.
- Stock can never go below zero; the item row is locked while an entry is saved, so two people
  can't take the last unit.
- Multi-item entries (`record_batch`) are all-or-nothing.
- Entries can't be edited or deleted (a trigger blocks it). Mistakes are fixed by **Reverse**.
- Items are archived, never deleted. SKUs are unique (case-insensitive); they can be changed with *Edit item details* (`update_item`).

**Categories (one field):** Partner prizes (`prizes`), Print material (`print`), Partner swag (`swag`),
Other consumables (`consumables`), Event supplies (`event_supplies`, returnable: drives "out at events"
and *Event return*). Each has a Dashboard card and an Inventory filter. The list and the help text per
category are at the top of `js/logic.js` (`CATEGORIES`, `CATEGORY_HINTS`); the database checks the
category too (`items_category_check`, `create_item`, `update_item`).
Until 2026-11-25 items also had a **kind** (sub-label, e.g. Stickers, Keyboards). The product owner
decided one field was enough because nothing depended on kind. The `items.kind` column still holds the
old values but is optional and unused; `create_item` / `update_item` keep a `p_kind` parameter that is
ignored, so older app versions don't break.

**Product list vs. items:** `products` is the global SKU list people pick from. A product becomes an
**item** (with stock) the first time someone sets it up and gives it a category. Products
never set up are "dormant". Items and products are linked by SKU.

## 5. Orders (ShipStation)

1. Someone exports orders from ShipStation as CSV (one row per item) and uploads it on **Orders**.
2. The import window guesses the columns (`Order - Number`, `Item - SKU`, `Item - Qty`,
   `Date - Order Date`, `Ship To - Country`, `Ship To - Company`, `Ship To - Name`,
   `Ship To - Address 1/2/3`, `Ship To - City`, `Ship To - State`, `Ship To - Postal Code`,
   `Ship To - Phone`, and common variants: see `ORDER_FIELDS` in `js/logic.js`). The user can change
   them. It defaults to **India only**.
3. Stored per order: order number, date, event (ship-to company), country and item lines, plus
   **ship-to details** (name, address lines, city, state, PIN, phone) so the packer can write the
   package label by hand. Ship-to details live in a separate table, `order_addresses`, that only people
   with the Packing & shipping permission can read (Viewers never see them). They are deleted with the
   order. Shown at the top of each order and on the packing screens, with a **Copy address** button.
   *(Decision 2026-11-20: originally no personal data was kept; the product owner asked for addresses
   because labels are written manually in the warehouse.)*
4. Re-importing is safe: an order that already exists is never duplicated and its item lines are never
   changed, but its **ship-to details are refreshed** from the file (latest export wins) and a missing
   event / date / country is filled in. So uploading the same file again adds addresses to orders
   imported before addresses were supported. The whole file is checked first; one bad row means
   nothing is imported, with a row-numbered error.
5. Each order line is matched to our product/item **by SKU**. If ShipStation writes a SKU differently,
   someone clicks **Match** once; the match is stored in `sku_matches` and applies to all past and
   future orders.
6. **Packing**: Packing & shipping can pick an order (or several, from the Orders list). It fills in
   what is still to pack. Every `ship` entry made this way stores `order_id`, and the order number
   becomes the entry's reference. Reversals keep the link.
7. Order progress is calculated, not stored: `open` (to pack) → `partly_packed` → `packed`, or
   `cancelled` (set by hand; can be reopened). See views `order_line_status` and `order_summary`.
8. Several orders at once: tick them on the Orders page → **Pack selected** →
   `#/ship?orders=id1,id2,…&i=N`. The top panel has arrows / numbered dots between orders and a
   combined **pick list** (remaining quantity per item across all selected orders, stock on hand,
   shortages, lines that can't be packed yet). After packing one order it jumps to the next.
9. Admins can delete wrongly imported orders, but never one that already has stock packed (cancel
   it instead).

Permissions: anyone with **Packing & shipping** can import orders, match SKUs and cancel/reopen.
Deleting orders needs **Remove products** (admins).

### Sync from ShipStation (API) and event dates

**Sync from ShipStation** on the Orders page (live mode, Packing & shipping) does the CSV import without a file.
It calls the Supabase Edge Function `shipstation-sync`, which holds the ShipStation API key as a Supabase
secret, so the key never reaches the browser.

- **Import orders and check event dates**: pulls every ShipStation order that is *awaiting shipment* or
  *on hold* (India only unless unticked) and passes them to the same `import_orders` function as a CSV
  import, with the caller's identity. Everything in points 3 to 5 above applies: no duplicates, ship-to
  details refreshed. Item lines without a SKU (such as digital gift cards) are left out and counted.
- **Event dates (Hack Day packs):** Zoho writes each Hack Day event pack order's internal note as
  `Original Event Date: 2026-12-16 - https://organize.mlh.com/events/16020-…`. The function reads that date
  and the OHQ event id, asks OHQ's public read-only endpoint (`https://organize.mlh.com/api/v2/events/<id>`,
  no login) for the event's current start date and status, and stores them on the order
  (`original_event_date`, `event_date`, `ohq_event_status`, `ohq_event_id`, `event_checked_at`) through
  `set_order_event_dates`. Orders show **Event *date*** under the order date, a **Moved** badge with the old
  date when they differ, a red **Event cancelled** badge when OHQ says the event is cancelled (the order
  itself also warns to check with the event team before packing), an **Event moved or cancelled** filter, and
  an **Open in OHQ** link in the order. OHQ only returns approved or cancelled events; others show "Event date
  not in OHQ". Date and status are replaced on every check, so an event that is un-cancelled clears the badge.
- **Only re-check event dates**: asks OHQ again for open orders that already have an OHQ event, without
  calling ShipStation.
- **Event-date notes for ShipStation (admins):** a dry run lists the open Hack Day pack orders (`CM-EP-…`)
  whose date moved and the note each would get, for example *Event date updated to Sat, Jan 9, 2027 on Dec 15,
  2026 by organizer* ("on" is the day the change was noticed). **Write to ShipStation** then puts it in the
  first empty custom field (1, then 2, then 3). It never replaces other text: if all three are used it writes
  nothing and says so. It re-reads each order first and skips any that shipped, updates its own note in place
  when the date moves again, and removes only its own note if the date moves back. It writes at most **10
  orders per run** and starts no new write after 90 seconds, and the ShipStation client never waits for the
  rate limit past 120 seconds: Supabase ends a request after 150 seconds without an answer, and ShipStation's
  limit (40 calls a minute per key, shared with Zoho's hourly import) can ask for a 60-second pause. Orders
  left over show as **Next run**; run it again for them. Writing is **off** until the Supabase secret
  `SHIPSTATION_ALLOW_WRITES` is `true`.
  ShipStation's API updates an order by re-sending all of it, so the function sends back exactly what it just
  read with one custom field changed.
  *(Decision 2026-12-15: the product owner asked for this; it is the one exception to "nothing is written back
  to ShipStation" and stays admin-only and switched off by default.)*

Before the first write: check ShipStation for automation rules, packing-slip templates or saved views that
read Custom Fields 2 and 3, and try it on one order. A Zoho "recalculate" of an open pack order re-sends
the order without custom fields, so the next write run adds the note again.

Code: `supabase/functions/shipstation-sync/` (the function) and `supabase/functions/_shared/shipstation-ohq/`
(ShipStation client, OHQ client, note parser, custom-field rules; plain TypeScript with `.ts` imports so
Deno and the Node tests both run it).

### Automatic sync every 6 hours and the Slack "orders to ship" message

- **Ship-by rule:** an order should ship at least **10 days before its event** (`app_settings.ship_lead_days`;
  change it with `update app_settings set value = '14' where key = 'ship_lead_days'`). It **needs shipping**
  once today is on or after that date and it isn't fully packed in the app. The Orders page shows
  **Ship by *date*** under each Hack Day pack's event date, a red **Ship now** badge, and a **Ship now (n)**
  filter (`js/logic.js` `shipByDate`, `needsShipping`; the alert uses the same rule in
  `_shared/shipstation-ohq/alerts.ts`).
- **Every 6 hours** (05:45, 11:45, 17:45, 23:45 IST) Supabase's scheduler (pg_cron, `supabase/cron.sql`) calls
  the server function `scheduled-sync`, which does exactly what **Import orders and check event dates** and
  **Only re-check event dates** do (India, read-only towards ShipStation). The Orders page says when it last
  ran, or what went wrong. Each run is a row in `sync_runs`.
- **Still waiting in ShipStation?** Every full pull stamps `orders.shipstation_seen_at` on each order
  ShipStation lists as awaiting or on hold (`mark_shipstation_seen`; manual syncs do it too). An open order
  that wasn't listed has been shipped or cancelled in ShipStation but not packed in the app; the alert says so.
- **Slack, weekdays 10:00 IST:** the same sync, then one message listing every order that needs shipping
  (event date, days to go, ship-by date, packed so far, "date moved from", the ShipStation warning above),
  open orders whose event is cancelled in OHQ, and a count of open orders with no event date. No message when
  nothing needs shipping. Order numbers, event names, dates and counts only: no addresses or phones.
- **Slack setup:** a Slack app with an *Incoming Webhook* for the channel; its URL goes in the Supabase secret
  `SLACK_WEBHOOK_URL` (only `https://hooks.slack.com/services/…` is accepted). Until then runs record
  `slack: not_configured` in `sync_runs.summary`. `APP_URL` (optional) changes the link in the message.
### Stock calculations on hold (physical count awaited)

Until the physical stock has been entered, the app's stock numbers aren't real, so the team works from
ShipStation. An admin switches this in **Settings → Stock calculations** (`app_settings.inventory_on_hold`,
`set_inventory_on_hold`, migration `018_inventory_hold`). It's **on hold** in the live system since 18 Dec 2026.
- **Everyone sees a notice** under every page title: physical stock count awaited, stock calculations on hold.
- **Orders follow ShipStation.** Each full pull (every 6 hours, or **Sync from ShipStation** on the Orders page)
  lists the orders still awaiting there. An order the app saw there before that is no longer listed gets
  `orders.shipstation_closed_at` (shipped or cancelled in ShipStation; cleared if it comes back). While on hold,
  `order_summary.progress` is **`shipped_in_shipstation`** for those orders (unless fully packed in the app): they
  leave **To pack**, **Ship now**, the Dashboard and the daily Slack "orders to ship" message, and show under
  **Packed or shipped** with a *Shipped in ShipStation* badge. An empty pull closes nothing.
- **The weekly low-stock Slack post is skipped**: the scheduler job `_run_low_stock_report` (`supabase/cron.sql`) checks the switch and records a `sync_runs` row with `summary.slack = skipped_inventory_on_hold` instead of calling the function.
- **Turning it on** (after the physical count, entered with *Correct stock after a physical count* on each item):
  stock counts again, and orders shipped in ShipStation but not packed in the app show as **To pack** again, with
  the Slack warning "No longer awaiting in ShipStation… but not packed in the app".

### Weekly low-stock message and "On order"

- **Mondays 10:05 IST** the same bot posts the items that are **low or out of stock and not on order**
  (`scheduled-sync` with `{"low_stock": true}`, cron job `apac-slack-low-stock`), each with a
  **Mark as ordered** button. Nothing is posted when there's nothing to order.
- **Mark as ordered** (Slack) records who clicked (`reorders`, *name (Slack)*) and swaps the button for
  **Undo** with "Marked as ordered by @person" in the message. If someone already marked it, the message says
  who. The click goes to the server function `slack-actions` (Slack's *Interactivity* request URL
  `https://jycrhomjigeyyhfwrklx.supabase.co/functions/v1/slack-actions`), which only acts on requests signed
  with the Slack app's signing secret (Supabase secret `SLACK_SIGNING_SECRET`) in the last 5 minutes.
- **In the app:** low items show a **Mark as ordered** button in the item panel (Inward permission), items on
  order show an **On order** badge (who and when in the tooltip and panel) with a **Not on order** button, and
  Inventory has an **On order** filter (`mark_item_ordered`, `clear_item_ordered`, view `items_on_order`).
- **When it clears:** as soon as stock for the item is **inwarded** (any inward except an event return). If
  nothing arrives within **3 weeks** it comes back in the Monday message flagged "still not delivered", and
  the badge reads **On order 3+ wks**; marking it again starts a new order.

- **Security:** the scheduler sends a random secret kept only in Supabase Vault (`scheduled_sync_secret`);
  `scheduled-sync` checks it with `cron_secret_ok` before doing anything, and runs with the service role, which
  `_require_perm` lets through (migration 014). Change the secret by updating it in Vault: the scheduler and
  the check both read it from there.

## 6. Users and permissions

Roles are presets; individual ticks can be changed per person on the Team page.
**Admins can always do everything**: `has_perm()` returns true for any active user whose role is `admin`,
`set_user_access` always stores the full list for admins, and the Team screen locks every tick for them.

| Permission (code) | Admin | Manager | Staff | Viewer |
|---|:-:|:-:|:-:|:-:|
| view (everyone active) | ✓ | ✓ | ✓ | ✓ |
| `ship` packing & shipping, orders | ✓ | ✓ | ✓ | – |
| `inward` | ✓ | ✓ | ✓ | – |
| `add_products` | ✓ | ✓ | ✓ | – |
| `scrap` | ✓ | ✓ | – | – |
| `adjust` physical count | ✓ | ✓ | – | – |
| `add_items` add items (with opening stock), import items | ✓ | ✓ | – | – |
| `edit_items` edit every item detail incl. the code (SKU), photos | ✓ | ✓ | – | – |
| `archive_items` archive / restore items | ✓ | ✓ | – | – |
| `manage_products` remove products, upload list | ✓ | – | – | – |
| `reverse` entries | ✓ | – | – | – |
| `manage_users` users and permissions; deleting orders (admins only) | ✓ | – | – | – |

Enforced in the database: `has_access()`, `has_perm(p)`, `_require_perm(p, message)`, and row level
security on every table. There must always be at least one active admin who can manage users
(`_guard_last_admin`). Deactivated users can't see anything. Active/inactive changes only through
`set_user_active` (which also bans or unbans the login); `set_user_access` (editing role and ticks) never
changes it, so an edit can't quietly bring back a deactivated person (fixed 2026-12-14). The UI hides what you can't do, but
that is only cosmetic.

### View-only links (shared)
Admins can let people look around without an account, for example for a demo: **Team → View-only links →
Create view-only link**. Choose who it's for (optional note), how long it works (**1, 5, 12 or 24 hours, or
3 days**; 5 hours by default) and whether to **include ship-to names, addresses and phone numbers** (off by
default), then **Copy**. The link looks like `…/#/view/<64 hex characters>`.
- **What viewers see:** every screen that needs no ticks (Dashboard, Inventory, Products, Orders, History,
  Settings), read-only. Ship-to details only if the admin ticked that option. Not the team list, not item photos
  (they sit in a private bucket that needs a sign-in), none of the action pages or buttons, and **no Export or
  other downloads**.
- **Shared (since `017_shared_view_links`):** any number of people can open the same link at the same time, as
  often as they like, until it expires or is revoked. Each open is counted (`open_count`). Links created before
  017 stay single-use: the first browser claims them and gets a browser key, everyone else gets "already used".
- **Ends on time:** a link stops working when its chosen time is up, opened or not. The Team page lists only
  **live** links (created by, note, shared or single use, with or without ship-to details, times opened, end
  time and time left); **Revoke now** ends one early,
  at once, even mid-look, and it drops off the list. The sidebar shows the viewer when it ends.
- **How it's built:** the database keeps only SHA-256 fingerprints of the link (and, for old single-use links,
  the browser key) in `view_links`, with no direct access for anyone, so the link is shown once and can't be
  recovered. The viewer's browser never signs in: it calls `claim_view_link(token)` and then
  `view_link_snapshot(token, key)` over the public REST endpoint (a shared link needs no key), which returns one
  read-only snapshot (`stock_levels`, newest 5,000 `movements`, `products`, `order_summary`,
  `order_line_status`, and `order_addresses` only when the link includes ship-to details); the app re-reads it at most every 30 seconds.
  `js/store.js` `ViewStore` serves the app from that snapshot and refuses every change.
- Admin functions: `create_view_link(note)`, `list_view_links()` (last 30 days), `revoke_view_link(id)`.

History: until 2026-11-25 one permission, `manage_items`, covered adding, editing and archiving items, and
the item code could never be changed. Migration `009_item_permissions` split it into the three above
(everyone who had it got all three) and made the code editable.

## 7. Database reference

Tables: `items`, `movements` (ledger), `products`, `user_access`, `orders`, `order_lines`,
`sku_matches`, `order_addresses` (ship-to details; readable only with the `ship` permission). Storage bucket `item-photos` (private, JPEG only, max 200 KB).

Views (all `security_invoker`, so row level security applies): `stock_levels`, `order_line_status`,
`order_summary`.

Functions the app calls (all `security definer`, `search_path = public`, permission-checked):

| Function | Used for |
|---|---|
| `my_access()` | the signed-in user's role and permissions |
| `create_item`, `import_items` | add items (+ opening stock) one by one or from CSV |
| `update_item` | edit an item, including its code (SKU). Past entries stay (they point to the item's id); the product list entry is renamed and order SKU matches follow the new code, and if imported orders used the old code directly a match old → new is added |
| `set_item_active` | archive / restore |
| `record_movement` | single entry (count adjustment) |
| `record_batch(type, lines, reason, reference, party, note, order_id)` | inward / ship / scrap, many lines, optional order |
| `reverse_movement` | admin undo |
| `add_product`, `remove_product`, `import_products` | product list |
| `import_orders`, `match_sku`, `set_order_status`, `delete_order` | orders |
| `set_order_event_dates` | event dates from OHQ, called by the `shipstation-sync` edge function (Packing & shipping) |
| `set_user_access`, `set_user_active` | team management (plus the `admin-users` edge function) |

Photos: the browser shrinks every photo to max 800 px and about 60 KB (JPEG) before upload
(`prepareImage` in `js/store.js`); the bucket refuses anything over 200 KB. They are shown through
short-lived signed links.

### Migrations (what is applied live)

| File | What it did |
|---|---|
| (initial) `schema.sql` v1 | items, ledger, stock view |
| `002_operations_flows` | Partner prizes / Event supplies, kinds, Inward / Packing & shipping / Scrap, admin-only reversal |
| `003_product_catalogue` | product list (+ `seed_products.sql`), Business cards / Other print |
| `004_users_and_permissions` | roles + per-person permissions everywhere |
| `005_item_photos` | `photo_path`, private photo bucket |
| `006_small_photos` | photo bucket limited to 200 KB JPEG |
| `007_orders` | orders, order lines, SKU matches, `movements.order_id`, order views and functions |
| `008_order_addresses` | ship-to details per order (packers only); re-import fills them in |
| `009_item_permissions` | item code editable; `manage_items` split into add / edit / archive; admins always have everything |
| `010_one_category_field` | Partner swag category added, "Consumables" shown as Other consumables, kind no longer required or checked |
| `011_audit_fixes` | editing a user keeps them deactivated; deleting orders is admin-only (security audit 2026-12-14) |
| `012_order_event_dates` | ShipStation order id, OHQ event id, event dates and OHQ event status on orders; `order_summary.event_date_changed` and `event_cancelled`; `set_order_event_dates` |
| `014_scheduled_sync` | `orders.shipstation_seen_at`, `mark_shipstation_seen`, `app_settings` (`ship_lead_days` = 10), `sync_runs`, `cron_secret_ok`, service role passes `_require_perm`; the scheduler itself is `supabase/cron.sql` |
| `016_reorders` | "On order": `reorders`, `items_on_order`, `mark_item_ordered`, `clear_item_ordered` (Inward, or Slack through `slack-actions`) |
| `015_service_role_grants` | What the scheduled sync (service role) may read, write and call |
| `013_view_links` | Disposable view-only links: `view_links`, `create_view_link`, `list_view_links`, `revoke_view_link`, `claim_view_link`, `view_link_snapshot` |
| `018_inventory_hold` | Stock calculations on hold: `app_settings.inventory_on_hold`, `set_inventory_on_hold`, `_inventory_on_hold`, `orders.shipstation_closed_at`, `mark_shipstation_seen(order_numbers, countries)` closes orders ShipStation no longer lists, `order_summary.progress` `shipped_in_shipstation` |
| `017_shared_view_links` | View-only links are shared (many viewers), last 1 to 72 hours (5 by default), ship-to details optional (off by default), `open_count` |

All up to `011` are applied to the live project. **Fresh install:** run `schema.sql` only (it already contains
everything), then `seed_products.sql`, then create the first admin (README).
**Existing database:** run only the migrations it hasn't had, in order.

## 8. Testing

Always test on a local copy before touching the live database.

- `node tests/logic.test.js` — the JavaScript rules, including orders and ShipStation CSV parsing.
- Database rules on a throwaway local Postgres (16):
  ```sh
  psql -f tests/supabase_stub.sql -f supabase/schema.sql   # fresh database
  psql -f tests/test.sql 2>&1 | grep -c ERROR               # expect 103, every one intended
  ```
  `supabase_stub.sql` fakes Supabase's `auth` and `storage` schemas. Each line in `test.sql` marked
  `-- expect error` must fail with a clear message; anything else must succeed.
- Migration check: restore a copy of the previous state, apply the new migration, and compare it with
  a fresh `schema.sql` install (columns, functions, views, policies, grants). They should match.
  (Known harmless difference: on live, the `items` columns are in a different order, so
  `stock_levels` lists them differently.)
- `tests/admin-users.test.ts` — the edge function (run with bun / deno).
- `node --test tests/scheduled-sync.test.ts` — the ship-by rule, the Slack message and the scheduled sync.
- `node --test tests/low-stock.test.ts` — the weekly low-stock message, its buttons and Slack's signature check.
- `node --test tests/shipstation-ohq.test.ts tests/shipstation-sync.test.ts` — the ShipStation / OHQ code and the
  `shipstation-sync` function, against fake ShipStation, OHQ and database (Node 22.18+, or `bun test`).
- Browser checks were done with Playwright against demo mode (open `index.html` with empty keys) at
  desktop and phone (390 px) sizes. `tests/fixtures/shipstation_sample.csv` is a sample export for
  trying the order import.

### Security reviews

- **`THREAT-MODEL.md`** (repository root) says who can attack the system, what each surface must keep true
  (with the file and function that enforces it), and what a finding must show. Security tools read it.
  It is a **draft written by Claude on 2026-12-14**; entries marked `(assumed)` need an owner's check.
  Keep it current when a change adds a screen, a database function or a permission.
- Audits use Cloudflare's open-source **security-audit** skill (github.com/cloudflare/security-audit-skill,
  MIT). Install it in Claude via Customize → Skills → Upload a skill (ZIP of `skills/security-audit`).
  For one change, ask for a *diff review* (minutes). For the whole repository, ask for a *full audit*: about
  15 read-only agents and 30 minutes for this codebase.
- Audit results (findings, baseline) contain vulnerability details: keep them out of the repository.
  First audit: 2026-12-14, 0 critical/high, 1 medium, 5 low; summarised in the Security Assessment doc.

## 9. Making a change (checklist)

1. Change the rule in `supabase/schema.sql` **and** write `supabase/migrations/NNN_name.sql` for the
   live database. Mirror it in `js/logic.js` if demo mode needs it.
2. Add tests to `tests/test.sql` and `tests/logic.test.js`; run both.
3. Check the screens in demo mode, desktop and phone width.
4. Apply the migration to Supabase **before** pushing app code that depends on it (otherwise the live
   site calls functions that don't exist yet).
5. Make sure `js/config.js` still has the live URL and publishable key, then push to `main`. Vercel
   deploys in about a minute.
6. **Update the docs in the same change**: this handbook (anything about how things work or why),
   `docs/CHANGELOG.md` (one line per change, dated) and the README if daily use changes. The product
   owner asked that documentation always moves together with the code.

## 10. Known limits and ideas for later

- **1,000-row limit:** Supabase returns at most 1,000 rows per request by default, so History and
  Orders show the newest 1,000. Fine for now; add paging or date filters when volumes grow.
- **Backups:** the free plan has no point-in-time restore. Export Inventory and History as CSV
  regularly, or move to a paid plan.
- **Ship-by lead time per event type:** one lead time (10 days) for every order today. If some packs need
  longer, `app_settings` could hold one per order-number prefix.
- **View-only links show no photos:** item photos need a signed-in user. If wanted, `view_link_snapshot`
  could be paired with a small Edge Function that signs photo URLs for a valid link.
- **Phone app:** the site works on phones. Next easy step is making it installable ("Add to Home
  screen", a web app manifest). A real APK would wrap the same site (e.g. Capacitor / Trusted Web
  Activity).
- Other ideas discussed: low-stock alerts (email / Slack), barcode scanning when packing, event
  records and pack templates, multiple warehouses.
