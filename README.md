# Warehouse Inventory

A simple web dashboard to track warehouse stock across three categories: **Devices** (keyboards, IoT kits, dev kits, hardware wallets…), **Print material** and **Consumables**.

- **Dashboard**: totals, low-stock and out-of-stock alerts, today's activity, recent entries
- **Inventory**: every item with its current stock, searchable and filterable, exportable to CSV
- **Stock out**: pick item, quantity, reason and order number. Shows "available now" and "after this entry" before you save
- **Stock in**: deliveries, returns, transfers, with PO/invoice number
- **History**: every entry ever made, with who made it and when. Filter, export, and **Reverse** mistakes
- **Import items**: set up day-0 stock for all items at once from a spreadsheet
- **Physical count**: open any item → "Correct stock after a physical count"

Works on desktop and phone. No build step: it's plain HTML, CSS and JavaScript.

---

## How the stock is calculated (the "brain")

Nobody ever types the stock number directly. Every change is saved as an **entry** in a ledger:

| Entry type | When it's used | Effect |
|---|---|---|
| Opening stock | Day 0, when the item is added | + |
| Stock in | Delivery, customer return, transfer | + |
| Stock out | Order, internal use, sample, damage… | − |
| Count adjustment | After a physical count | ± the difference |
| Reversal | Undoing a wrong entry | opposite of the original |

**Stock on hand = the total of all entries for that item.** Each entry also stores the balance right after it, so you can see the running balance in History.

Rules that are always enforced, by the database itself, not just the screen:

1. Stock can **never go below zero**. A stock-out bigger than what's available is refused with a clear message.
2. A stock-out needs a **reason**. A **Customer order** also needs an **order number**.
3. Entries **can't be edited or deleted**, even by an admin through the database. Mistakes are fixed with **Reverse**, so the history stays honest.
4. Opening stock can only be set **once** per item. After that, use Stock in or a count adjustment.
5. Two people can't take the last unit at the same time: the item is locked while an entry is saved.
6. Imports are **all-or-nothing**. If one row is wrong, nothing is imported and you're told which row to fix.
7. Item codes (SKU) are unique and permanent. Items are **archived**, never deleted, so history stays intact.

An item is **Low stock** when its stock is at or below its *reorder level*, and **Out of stock** at 0.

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
2. When the project is ready, open **SQL Editor** (left menu) → **New query**.
   Open `supabase/schema.sql` from this folder in Notepad or TextEdit, copy **everything**, paste it in, and click **Run**.
   You should see *"Success. No rows returned."* Only run this once.
3. **Stop strangers from signing up:** go to **Authentication → Sign In / Providers** (may be under *Settings* in some versions) and turn **off** "Allow new users to sign up".
4. **Create a login for each person:** **Authentication → Users → Add user → Create new user**. Enter their email and a password, and tick **Auto Confirm User**. Each person's name appears in History next to the entries they make.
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

- **Something leaves the warehouse** → **Stock out** → search the item → quantity → reason → order number → **Record stock out**.
- **Something arrives** → **Stock in** → item → quantity → PO / invoice number (optional) → **Record stock in**.
- **Entered something wrong?** → **History** → find the entry → **Reverse** → write why → then enter it again correctly.
- **Did a physical count?** → **Inventory** → click the item → type the counted quantity under *Correct stock after a physical count* → **Save count**.
- **New product?** → **Inventory** → **Add item**, with its current stock as the opening stock.

---

## Setting up day 0 with many items

1. **Import items** → **Download template**.
2. Open it in Excel or Google Sheets and fill one row per item:
   - `sku`: short unique code, e.g. `KB-K120`
   - `name`: e.g. `Mechanical keyboard`
   - `category`: `Devices`, `Print material` or `Consumables`
   - `model_number`, `unit` (pcs, box, roll…), `reorder_level`, `notes`: optional
   - `opening_qty`: how many you have today
3. Save as **CSV** (Excel: *File → Save As → CSV UTF-8*; Google Sheets: *File → Download → CSV*).
4. Upload it. Every row is checked first, and you only import once everything shows **OK**.

---

## Changing things later

| What | Where |
|---|---|
| Company name, database keys | `js/config.js` |
| Stock-out / stock-in reasons, units | `js/logic.js` (top of file: `OUT_REASONS`, `IN_REASONS`, `UNITS`). Keep `Customer order` spelled exactly, because the order-number rule depends on it. |
| Colours | `css/styles.css` (top of file: `--accent`, etc.) |
| Add a 4th category | `js/logic.js` (`CATEGORIES`) **and** in Supabase run: `alter table items drop constraint items_category_check, add constraint items_category_check check (category in ('devices','print','consumables','your_new_one'));` and update the same list inside `create_item` in `schema.sql`. Ask for help with this one. |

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
supabase/schema.sql   database tables, rules and security (run once in Supabase)
tests/                automated checks of the rules (for developers)
```

## Good next steps

- **Roles**: e.g. a "viewer" login that can see stock but not change it
- **Low-stock alerts** by email or Slack each morning
- **Barcode / QR scanning** on the Stock out screen using a phone camera
- **Multiple warehouses / locations**
- **Suppliers and cost price**, for stock value reports
