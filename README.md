# Warehouse Inventory (MLH APAC)

A simple web dashboard to run the warehouse: what's on the shelves, what goes out for each order, what comes back, and what gets scrapped.

- **Live:** https://apacinventory.vercel.app (Vercel, auto-deploys from `main`) with Supabase for data and logins.
- **Picking this project up again?** Read [docs/HANDBOOK.md](docs/HANDBOOK.md) (how everything works and why) and [docs/CHANGELOG.md](docs/CHANGELOG.md) (what changed and when).

**Categories**: every item belongs to one category (there is no second "kind" field). A product from the product list must be given its category (once) before any stock can be added for it:

| Category | What goes in it |
|---|---|
| Partner prizes | Prizes from partners: keyboards, dev kits, hardware wallets, gadgets… |
| Print material | MLH printed material: stickers, postcards, flyers, business cards… |
| Partner swag | Partner swag and partner stickers: t-shirts, hoodies, bottles, bags… |
| Other consumables | Everything else that gets used up: tape, cutters, zipper bags, scrunchies… |
| Event supplies | Things that come back after events: table cloths, banners, standees, hardware lab |

**Screens**
- **Dashboard**: totals, low/out-of-stock alerts (click any of the four number cards to see those items in Inventory), today's orders packed / shipped / inward / scrapped, **pending orders** (imported but not fully packed, with a *Pack all* button), event supplies currently out at events
- **Products**: shows products that are set up in inventory, with a **category filter** (counts per category; link straight to one with `#/products?cat=swag`). Admins can also switch to **Dormant** (in the product list but never set up). The full list (SKU + name, from the global All_Products list) is what people pick from when adding items or recording inward. Anyone can add a product; **only admins can remove products or upload a new list** (new SKUs are added, nothing is deleted).
- **Inventory**: every item with stock on hand, filter by category and status, export to CSV
- **Orders**: orders imported from a **ShipStation** CSV export, or pulled straight from ShipStation with **Sync from ShipStation** (India only by default). Hack Day event packs also show the **event date** from OHQ, with a **Moved** badge when the organizer changed it after the order was placed, an **Event cancelled** badge when it's cancelled in OHQ, and an *Event moved or cancelled* filter; admins can note moved dates in ShipStation's custom fields. Orders sync from ShipStation **automatically every 6 hours**. While **stock calculations are on hold** (physical count awaited; admins switch it in Settings), everyone sees a notice, orders follow ShipStation (an order shipped there leaves *To pack* and the Slack message) and the weekly low-stock post is skipped; each Hack Day pack shows its **ship-by date** (10 days before the event) with a **Ship now** badge and filter, and weekdays at 10:00 IST a **Slack message** lists the orders that need shipping. Each order shows its **ship-to name, address and phone** (with a *Copy address* button for the label) and what was asked for vs. what was packed. Tick several orders to **pack** or **delete** them together. Ship-to details are only visible to people who can pack.
- **Packing & shipping**: one order number, many items. Picks material off the shelf and deducts it. Choose an imported order to fill in what's left to pack and link the stock to that order. Packing several orders shows arrows between them and one combined **pick list**.
- **Inward**: material arriving from a **Purchase order**, a **Return order**, or an **Event return** (event supplies coming back)
- **Scrap**: write off outdated / damaged material, tracked separately from shipments
- **On order**: mark a low item as ordered from its panel or from the **Monday Slack message** (button per item); it shows an **On order** badge until the stock is inwarded.
- **History**: every entry, who made it and when. **Only admins can reverse entries.**
- **Team** (admins): add people, choose their role and permissions, reset passwords, deactivate; create **view-only links** to let people look around without an account (read-only with no downloads, any number of people can use the same link, lasts 1 to 72 hours with 5 as the default, shows ship-to addresses only if you tick it, can be revoked)
- **Import items**: set up day-0 stock from a spreadsheet
- **Settings → Appearance**: MLH colours (default), Dark, or Match my device; or tap the sun/moon button next to your name. Each person/device chooses their own.
- **Physical count**: open any item → "Correct stock after a physical count"
- **Item history**: open any item → **Show history** (hidden until you ask for it). Everything is also on the **History** page.
- **Photos**: open any item → *Add a photo* (Admins and Managers). Click a photo to see it full size. Photos are only for identification, so the app compresses them to about 60 KB (max 800px) before upload; the database refuses anything over 200 KB. They are stored privately in Supabase.
- Any product name (Inventory, Products, History, Dashboard) opens its details, and any linked order number opens the order.

Works on desktop and phone (on phones, use the **Menu** button at the top). No build step: plain HTML, CSS and JavaScript.

What this app does **not** track, by design: shipping status / tracking IDs (those stay in ShipStation) and cost.

---

## How the stock is calculated (the "brain")

Nobody ever types the stock number directly. Every change is saved as an **entry** in a ledger:

| Entry type | When it's used | Effect |
|---|---|---|
| Opening stock | Day 0, when the item is added | + |
| Inward | Purchase order, return order, event return | + |
| Packed & shipped | Material picked for an order or event | − |
| Scrapped | Outdated, damaged, expired or lost material | − |
| Count adjustment | After a physical count | ± the difference |
| Reversal | Undoing a wrong entry (admins only) | opposite of the original |

**Stock on hand = the total of all entries for that item.** For event supplies the app also shows **out at events** = units shipped − units returned.

Rules that are always enforced, by the database itself, not just the screen:

1. Stock can **never go below zero**. Shipping or scrapping more than is available is refused.
2. Packing & shipping needs an **order number**. Purchase and return orders need their **order number**. Scrapping needs a **reason**.
3. A multi-item entry is **all-or-nothing**: if one line fails, nothing in that order is saved.
4. **Event return** only accepts event supplies.
5. Entries **can't be edited or deleted**. Mistakes are fixed with **Reverse**, which **only admins** can do.
6. Opening stock can only be set **once** per item.
7. Two people can't take the last unit at the same time: the item is locked while an entry is saved.
8. Imports are **all-or-nothing**, and item codes (SKU) are unique and permanent. Items are archived, never deleted.

**Users and permissions**: managed in the app on the **Team** page (admins only).

| Permission | Admin | Manager | Staff | Viewer |
|---|:-:|:-:|:-:|:-:|
| View dashboard, inventory, history, export | ✓ | ✓ | ✓ | ✓ |
| Packing & shipping, import / match / cancel orders | ✓ | ✓ | ✓ | – |
| Inward | ✓ | ✓ | ✓ | – |
| Add products to the list | ✓ | ✓ | ✓ | – |
| Scrap | ✓ | ✓ | – | – |
| Physical count adjustment | ✓ | ✓ | – | – |
| Add items, import items | ✓ | ✓ | – | – |
| Edit item details (code, name, category…) and photos | ✓ | ✓ | – | – |
| Archive / restore items | ✓ | ✓ | – | – |
| Remove products / upload product list | ✓ | – | – | – |
| Reverse entries | ✓ | – | – | – |
| Manage users and permissions, delete orders (admins only) | ✓ | – | – | – |

- **Add a user:** Team → Add user → name, email, role (ticks can be adjusted per person) → Create user. Share the email and temporary password it shows; they can change it from **My account** (click your name at the bottom of the sidebar).
- **Change someone's access:** Team → Edit. **Reset a password:** Team → Reset password.
- **Deactivate** instead of deleting: they can't sign in, but their history stays. Editing a deactivated person's role or ticks keeps them deactivated; use **Activate** to bring them back. You can't deactivate yourself, and there must always be at least one active admin.
- People with Inward (e.g. Staff) can set up a product from the product list while recording inward (no opening stock); adding brand-new items is for Managers and Admins.
- **Admins can always do everything**; their ticks are locked on. Every other role can be customised per person.
- Permissions are enforced by the database, not just hidden in the screens.
- Logins are created by a small Supabase server function (`supabase/functions/admin-users`) so the secret service key never reaches the browser.

**Fresh install only — first admin:** after creating your own login in Supabase → Authentication → Users, run in SQL Editor:
```sql
insert into public.user_access (user_id, email, role, perms)
select id, email, 'admin', public.role_perms('admin') from auth.users where email = 'you@example.com';
```
and deploy the server function: `supabase functions deploy admin-users`.

---

## Step 1: Try it right now (2 minutes, no setup)

Unzip the folder and double-click `index.html`. It opens in **demo mode** with sample data. Everything works, but the data is saved only in that browser. Use "Start empty" in the sidebar to clear the samples.

---

## Step 2: Set up the database (about 15 minutes)

You'll use **Supabase**, which is free. It stores the data and handles logins.

1. Go to **supabase.com** → sign up → **New project**.
   - Name: `warehouse-inventory`
   - Region: the one closest to you (e.g. *Mumbai* for India)
   - Set a database password and keep it somewhere safe.
2. When the project is ready, open **SQL Editor** (left menu) → **New query**. (Upgrading an existing project instead? Run the files in `supabase/migrations/` in order rather than `schema.sql`.)
   Open `supabase/schema.sql` from this folder in Notepad or TextEdit, copy **everything**, paste it in, and click **Run**.
   You should see *"Success. No rows returned."* Only run this once.
3. **Stop strangers from signing up:** go to **Authentication → Sign In / Providers** (may be under *Settings* in some versions) and turn **off** "Allow new users to sign up".
4. **Create your own login:** **Authentication → Users → Add user → Create new user**, tick **Auto Confirm User**, then make yourself admin (see *Users and permissions* above). Everyone else is added from the app's **Team** page.
5. **Get your keys:** **Project Settings → API** (called *API Keys* in newer versions). Copy:
   - **Project URL** (looks like `https://abcdxyz.supabase.co`)
   - **anon public** key (or the **publishable** key in newer projects). This key is meant to be public, so it's safe in a website. **Never** use the `service_role` / secret key.
6. Open `js/config.js` in a text editor and paste them in:
   ```js
   SUPABASE_URL: 'https://abcdxyz.supabase.co',
   SUPABASE_ANON_KEY: 'eyJhbGciOi...your key...',
   COMPANY_NAME: 'Your Company',
   ```
   Save. Now double-click `index.html` again. You'll see a login screen. Sign in with a user from step 4.

> Note: on the free plan, Supabase pauses a project that has had no activity for about a week. Daily use keeps it awake. If it ever pauses, click **Restore** in the Supabase dashboard. No data is lost.

---

## Step 3: Put it online (about 10 minutes)

### Option A: Vercel (what you asked for)
Vercel deploys from GitHub, so it takes two short steps:

1. **GitHub:** sign up at github.com → **New repository** → name it `warehouse-inventory` → set it to **Private** → Create.
   On the new repo page, click **"uploading an existing file"**, drag in **everything inside** the project folder (`index.html`, the `css`, `js` and `supabase` folders, etc.) → **Commit changes**.
2. **Vercel:** sign up at vercel.com **with your GitHub account** → **Add New… → Project** → choose `warehouse-inventory` → **Import**.
   Leave the settings as they are (Framework Preset: *Other*, no build command) → **Deploy**.
   In under a minute you get a link like `warehouse-inventory.vercel.app`. Share it with your team.

When you upload a change to GitHub later, Vercel updates the site automatically.

### Option B: Netlify Drop (fastest, no GitHub)
Go to **app.netlify.com/drop** and drag the whole project folder onto the page. You get a live link in seconds. Create a free account to keep it.

---

## Daily use (for the person entering stock)

- **New orders from ShipStation** → in ShipStation export orders as CSV → **Orders** → **Import orders** → choose the file → check the columns (India only is selected) → **Import orders**. Importing the same file again is safe: nothing is duplicated, and it fills in ship-to details for orders imported earlier.
- **Writing the label** → open the order (or look at the top of the packing screen) → **Copy address**, or write it from the *Ship to* box.
- **SKU shows "Not matched"** → open the order → **Match** → pick our product. It's remembered for every future order.
- **Packing one order** → open it on **Orders** → **Pack this order** (or **Packing & shipping** → choose the order). What's left to pack is filled in → adjust if needed → **Pack & ship**.
- **Packing several orders** → **Orders** → tick them → **Pack selected** → pick everything on the pick list → pack each order (**Pack this order & go to next**), using the arrows to move between orders.
- **Packing without an imported order** → **Packing & shipping** → type the order number → ship to / event → add each item and quantity (press Enter for the next line) → **Pack & ship**.
- **Material arrives** → **Inward** → source (Purchase order / Return order / Event return) → its number → items → **Record inward**.
- **Event supplies come back** → **Inward** → source **Event return** (or open the item and click **Record return**).
- **Throwing out old material** → **Scrap** → reason (Outdated, Damaged…) → items → **Scrap material**.
- **Entered something wrong?** → ask an admin. They open **History**, find the entry, click **Reverse** and write why. Then enter it again correctly.
- **Did a physical count?** → **Inventory** → click the item → type the counted quantity under *Correct stock after a physical count* → **Save count**.
- **New product?** → **Inventory** → **Add item**, with its current stock as the opening stock.

---

## Setting up day 0 with many items

1. **Import items** → **Download template**.
2. Open it in Excel or Google Sheets and fill one row per item:
   - `sku`: short unique code, e.g. `KB-K120`
   - `name`: e.g. `Mechanical keyboard`
   - `category`: `Partner prizes`, `Print material`, `Partner swag`, `Other consumables` or `Event supplies`
   - `model_number`, `unit` (pcs, box, roll…), `reorder_level`, `notes`: optional
   - `opening_qty`: how many you have today
3. Save as **CSV** (Excel: *File → Save As → CSV UTF-8*; Google Sheets: *File → Download → CSV*).
4. Upload it. Every row is checked first, and you only import once everything shows **OK**.

---

## Changing things later

| What | Where |
|---|---|
| Company name, database keys | `js/config.js` |
| Inward sources, scrap reasons, units | `js/logic.js` (top of file: `INWARD_SOURCES`, `SCRAP_REASONS`, `UNITS`). Inward sources are also checked in the database (`supabase/schema.sql`), so change them in both places. |
| Colours | `css/styles.css` (top of file: `--accent`, etc.) |
| Add another category | `js/logic.js` (`CATEGORIES`, `CATEGORY_HINTS`) **and** the `items_category_check` constraint plus `create_item` / `update_item` in the database (see migration `010_one_category_field` for an example), and an icon (`cat_<key>` in `js/app.js`). Ask for help with this one. |

**Backups:** use **Export** on the Inventory and History pages any time to download CSVs. Supabase also keeps its own backups.

---

## Project files

```
index.html            the page
css/styles.css        the look
js/config.js          your settings (only file you must edit)
js/logic.js           inventory rules, used in demo mode + for instant form checks
js/store.js           saves/loads data (demo: browser; live: Supabase)
js/app.js             screens and buttons
supabase/schema.sql   database tables, rules and security (fresh install: run once in Supabase)
supabase/migrations/  upgrades for an existing database, run in order (all applied to the live project)
supabase/seed_products.sql   the global product list
supabase/functions/admin-users   server function that creates logins and resets passwords
tests/                automated checks of the rules (for developers)
docs/HANDBOOK.md      how everything works, live setup, how to change things safely
docs/CHANGELOG.md     what changed and when
```

## Good next steps

- **Automatic ShipStation sync** (read-only API key, India orders every 15–30 minutes). See the handbook.
- **Install on phones** (Add to Home screen), later an Android APK
- **Low-stock alerts** by email or Slack each morning
- **Barcode / QR scanning** on the Packing & shipping screen using a phone camera
- **History beyond 1,000 entries** (paging) and regular backups
