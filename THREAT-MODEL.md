# Threat model: APAC Inventory (MLH India warehouse)
<!-- threat-model-format: 1 -->
<!-- DRAFT 2026-12-14, written by Claude from the code. Not yet reviewed by an owner. -->

## System
A warehouse inventory web app for MLH's APAC (India) warehouse: stock of prizes, print material, swag,
consumables and event supplies; inward, packing & shipping, scrap; ShipStation orders imported from CSV.
Static site on Vercel (`index.html`, `js/`, `css/`), no build step; data, rules and logins in one Supabase
project (Postgres with row-level security, Storage, Auth, one Edge Function). Used by a small internal team
(about 3 to 10 people) (assumed). Internet-facing: anyone can load the site and reach the Supabase API with the
public key in `js/config.js`. `tests/`, `supabase/seed_products.sql` and demo mode (`LocalStore`) do not
handle live data.

## Principals
- P1 Internet visitor: anyone, no login. Controls: any HTTP request to the site, the Supabase REST/RPC/Storage/Auth
  APIs (with the public key) and the Edge Function. Trusted for: nothing.
- P2 Signed-in stranger: has an Auth login but no active `user_access` row (self-sign-up if enabled, a
  deactivated teammate, a half-created user). Controls: the same requests with a valid JWT. Trusted for: nothing.
- P3 Viewer: active, no permissions. Controls: reads. Trusted for: viewing stock, items, orders and history.
- P4 Staff / Manager: active, with ticks from `ship`, `inward`, `add_products`, `scrap`, `adjust`, `add_items`,
  `edit_items`, `archive_items`, `manage_products`, `reverse`. Controls: every argument of the RPCs their ticks
  allow, CSV files they import (item, product and ShipStation order files), photos they upload, free-text fields.
  Trusted for: exactly the actions ticked.
- P5 Admin (role `admin`, holds `manage_users`): trusted for everything, including users and permissions.
- P6 ShipStation export / product-list CSV: data that a P4 imports; names, addresses and SKUs typed by third
  parties (event organisers, customers). Trusted for: nothing; treated as untrusted text.
- P8 View-link holder: anyone who has a shared view-only link (or, for links made before 017, whoever opened a
  single-use link first), with no login. Controls: the link token, the browser key (single-use links), the URL
  hash. Trusted for: reading the snapshot (ship-to details only if the admin ticked that option for the link)
  until the link expires or is revoked; nothing else.
- P7 ShipStation API and OHQ responses read by `shipstation-sync`: the same third-party text as P6, plus
  internal notes and event dates. Trusted for: nothing; treated as untrusted text.

## Assets
- A1 Stock ledger (`movements`): the record of every unit in or out. Wrong or deleted entries mean lost goods
  or false counts.
- A2 Ship-to personal data (`order_addresses`): names, addresses, phones of recipients.
- A3 Accounts and permissions (`user_access`, Supabase Auth): control of who can do what.
- A4 Item, product and order records, including SKU matches that decide which stock an order consumes.
- A5 Item photos (Storage bucket `item-photos`, private).
- A6 Sessions of signed-in users (Supabase JWT in browser storage).
- A7 The ShipStation API key (full access to MLH's ShipStation account) and the orders in ShipStation.

## Wanted
- W1 A P1 or P2 reads or changes any data. Where: S1, S2, S3, S4. Why: the app is on the internet. (assumed)
- W2 A P3/P4 performs an action their ticks do not allow, or raises their own permissions. Where: S2, S4. (assumed)
- W3 A stock entry is changed, deleted or recorded so that a balance goes negative or the ledger no longer sums to
  stock. Where: S2. (assumed)
- W4 Script injection: text from P4 or P6 (item names, SKUs, notes, addresses, CSV cells) runs as code in another
  user's browser, or a session token is taken. Where: S5. (assumed)
- W5 Ship-to personal data reaches someone without the `ship` permission. Where: S1, S2. (assumed)
- W6 Takeover of an admin account. Where: S4, S5. (assumed)
- W7 Someone without the right ticks pulls orders through `shipstation-sync`, or anyone but an admin changes an
  order in ShipStation, or the ShipStation key leaves the server. Where: S6.

## Not wanted
(None stated by the owners yet.)

## Validation
- V1 A finding names the principal (P1 to P6), the exact request or file they send, and the path from the entry
  point to the operation, with file and symbol for each step.
- V2 Database rules can be checked with `tests/test.sql` on a local Postgres with `tests/supabase_stub.sql`
  (see `tests/README.md`); app rules with `node tests/logic.test.js`.
- V3 A missing browser hardening (headers, script pinning) counts as a finding only with the concrete attack it
  enables. (assumed)

## Surfaces
### S1 Database tables and views (Supabase REST)
- paths: `supabase/schema.sql`, `supabase/migrations/*.sql`
- reached by: P1, P2, P3, P4, P5
- input: table and view reads with any filter; direct INSERT/UPDATE/DELETE attempts
- invariants:
  - I1 Every table has row-level security; reads need an active team member. Enforced: `supabase/schema.sql` `has_access`, policies "active users can view …".
  - I2 Ship-to details are readable only with the `ship` permission, or through a view-only link an admin created (S7). Enforced: `supabase/schema.sql` policy "packers can view ship-to details", `view_link_snapshot`.
  - I3 No table accepts direct writes from clients except `items.photo_path` (needs `edit_items`). Enforced: `supabase/schema.sql` grants and policy "item editors can set item photos".
  - I4 Stock entries are append-only. Enforced: `supabase/schema.sql` `prevent_ledger_changes`, trigger `movements_append_only`.
- sinks: reads of A1 to A4

### S2 Database functions (Supabase RPC)
- paths: `supabase/schema.sql`, `supabase/migrations/*.sql`
- reached by: P1 (refused), P2, P3, P4, P5
- input: every RPC argument, including JSON row arrays from CSV imports
- invariants:
  - I5 Every function that changes data checks a permission first; active admins pass every check. Enforced: `supabase/schema.sql` `_require_perm`, `_require_user`, `has_perm`.
  - I6 Stock can never go below zero, also under concurrent requests. Enforced: `supabase/schema.sql` `record_movement` (row lock `for update`, `_balance`).
  - I7 Multi-line entries are all-or-nothing. Enforced: `supabase/schema.sql` `record_batch`.
  - I8 Only `manage_users` can change permissions, and at least one active admin always remains. Enforced: `supabase/schema.sql` `set_user_access`, `set_user_active`, `_guard_last_admin`.
  - I9 Functions run with a fixed search path. Enforced: `supabase/schema.sql` `set search_path = public` on every security-definer function.
  - I15 Editing a person's role or ticks never changes whether they are active; only `set_user_active` does. Enforced: `supabase/schema.sql` `set_user_access` (on conflict keeps `is_active`).
  - I16 Deleting an order needs `manage_users` (admins), and never one with packed stock. Enforced: `supabase/schema.sql` `delete_order`.
- sinks: inserts into `movements`, `items`, `products`, `orders`, `order_lines`, `order_addresses`, `sku_matches`, `user_access`

### S3 Photo storage
- paths: `supabase/schema.sql`, `supabase/migrations/005_item_photos.sql`, `supabase/migrations/006_small_photos.sql`, `js/store.js`
- reached by: P1 (refused), P2, P3, P4
- input: uploaded files and their paths
- invariants:
  - I10 The bucket is private; viewing needs an active member, changing needs `edit_items`; JPEG only, at most 200 KB. Enforced: `supabase/schema.sql` storage policies and bucket settings.
- sinks: stored objects, signed URLs

### S4 User-management Edge Function and Auth
- paths: `supabase/functions/admin-users/*.ts`
- reached by: P1, P2, P3, P4, P5
- input: JSON body (`action`, `email`, `password`, `role`, `perms`, `user_id`) and the caller's bearer token
- invariants:
  - I11 Every action first checks that the caller has `manage_users`, using the caller's own token. Enforced: `supabase/functions/admin-users/handler.ts` `handle` (`has_perm`).
  - I12 The service-role key is used only inside the function, never sent to a browser. Enforced: `supabase/functions/admin-users/index.ts`.
- sinks: Auth user creation, password reset, ban/unban

### S6 ShipStation sync Edge Function
- paths: `supabase/functions/shipstation-sync/*.ts`, `supabase/functions/_shared/shipstation-ohq/*.ts`
- reached by: P1, P2, P3, P4, P5; reads P7
- input: JSON body (`action`, `countries`, `since`, `apply`) and the caller's bearer token; ShipStation and OHQ responses
- invariants:
  - I15 `import` and `check_dates` need `ship`, `note_changes` needs `manage_users`, checked with the caller's own token. Enforced: `supabase/functions/shipstation-sync/handler.ts` `handle` (`has_perm`).
  - I16 Database writes go through `import_orders` and `set_order_event_dates` as the caller (no service-role key in this function). Enforced: `supabase/functions/shipstation-sync/index.ts`, `supabase/schema.sql` `set_order_event_dates`.
  - I17 The ShipStation key lives only in Supabase secrets and is never returned. Enforced: `supabase/functions/shipstation-sync/index.ts`.
  - I18 ShipStation is changed only by `note_changes` with `apply: true`, when `SHIPSTATION_ALLOW_WRITES=true`, only on open `CM-EP-` orders, only one custom field per order, never over text the function didn't write, and at most 10 orders per run. Enforced: `handler.ts` `handle`, `_shared/shipstation-ohq/sync.ts` `syncEventDates`, `custom-fields.ts` `planCustomFieldWrite`.
- sinks: ShipStation `POST /orders/createorder`, `import_orders`, `set_order_event_dates`

### S7 View-only links
- paths: `supabase/migrations/013_view_links.sql`, `017_shared_view_links.sql`, `js/store.js` `ViewStore`, `js/app.js` `viewLinksCard`
- reached by: P1, P8 (claim, snapshot); P5 (create, list, revoke)
- input: link token and browser key (any string); the note text, hours (1 to 72) and the ship-to option (admins)
- invariants:
  - I19 Only admins create, list and revoke links; nobody can read `view_links` directly. Enforced: `create_view_link`, `list_view_links`, `revoke_view_link` (`_require_perm('manage_users')`), RLS with no policies and no grants.
  - I20 The database never holds a usable link or browser key, only SHA-256 fingerprints. Enforced: `_view_hash`, `create_view_link`, `claim_view_link`.
  - I21 A link opens only before it expires (1 to 72 hours after creation, chosen by the admin) and while not revoked. A shared link (017) opens for anyone who has it; a single-use link (before 017) is claimed at most once, atomically. Enforced: `create_view_link` (hours checked), `claim_view_link` (single `UPDATE … WHERE (multi_use OR claimed_at IS NULL)`).
  - I22 The snapshot needs the matching link (and browser key for single-use links), an opened, unexpired and unrevoked link; it includes ship-to details only when the link's `include_addresses` is set, and never includes `user_access` or any write. The app hides Export and refuses downloads in view mode. Enforced: `view_link_snapshot`; the app's `ViewStore` refuses every write method, and write RPCs need a signed-in user anyway (G1).
- sinks: `view_link_snapshot` (reads every app table except the team list)

### S8 Scheduled sync and Slack alert
- paths: `supabase/functions/scheduled-sync/*.ts`, `supabase/functions/_shared/shipstation-ohq/alerts.ts`, `supabase/cron.sql`, migration `014_scheduled_sync.sql`
- reached by: P1 (the function URL is public, `verify_jwt` off); pg_cron
- input: `x-sync-secret` header, JSON body `alert`; ShipStation and OHQ responses (P7)
- invariants:
  - I23 Nothing runs unless the header matches the Vault secret `scheduled_sync_secret` (32+ characters). Enforced: `scheduled-sync/handler.ts` `handleScheduled`, `cron_secret_ok` (not callable by anon or signed-in users).
  - I24 The service role passes `_require_perm`; only Supabase's servers hold its key, and it could already change every table. Enforced: `_is_service` (JWT `role` claim, verified by Supabase).
  - I25 Slack gets order numbers, event names, dates and counts only (escaped for Slack), and only to a `https://hooks.slack.com/services/` URL from a Supabase secret. Enforced: `alerts.ts` `slackMessage`, `handleScheduled` `SLACK_HOOK`.
  - I25a Only an admin can put stock calculations on hold or turn them back on; an empty ShipStation pull never marks orders as gone. Enforced: `set_inventory_on_hold` (`_require_perm('manage_users')`), `mark_shipstation_seen` (closes only when the list is non-empty).
- sinks: `import_orders`, `mark_shipstation_seen`, `set_order_event_dates`, `sync_runs`, Slack webhook

### S9 Slack buttons (slack-actions)
- paths: `supabase/functions/slack-actions/*.ts`, `supabase/functions/_shared/shipstation-ohq/low-stock.ts`, migration `016_reorders.sql`
- reached by: P1 (public URL, `verify_jwt` off); Slack on behalf of anyone in the channel
- input: form body with `payload` (button, item id, Slack user, message, `response_url`), Slack signature headers
- invariants:
  - I26 Nothing happens unless the request is signed with `SLACK_SIGNING_SECRET` and is under 5 minutes old (constant-time compare). Enforced: `slack-actions/handler.ts` `slackSignatureOk`.
  - I27 A click can only mark or clear "on order" for one active item (UUID checked); it never changes stock. Enforced: `handleAction`, `mark_item_ordered`, `clear_item_ordered`.
  - I28 Replies go only to Slack's own `https://hooks.slack.com/` response URL. Enforced: `handleAction` `RESPONSE_URL`.
- sinks: `mark_item_ordered`, `clear_item_ordered`, Slack response_url

### S5 Browser app
- paths: `index.html`, `js/*.js`, `css/*.css`
- reached by: P1 (loads the page), P3, P4, P5; renders data from P4 and P6
- input: everything read from the database; CSV files chosen by P4; the URL hash
- invariants:
  - I13 All data placed into HTML is escaped. Enforced: `js/app.js` `esc`.
  - I14 CSV exports neutralise spreadsheet formulas, including values that start with a tab or carriage return. Enforced: `js/logic.js` `toCSV`.
- sinks: `innerHTML`, file downloads, clipboard, signed photo URLs

## Global invariants
- G1 Permissions are enforced by the database; hiding a button in the app is cosmetic only. Enforced: `supabase/schema.sql` `_require_perm`, row-level security policies.
