# Dine Central

Multi-tenant restaurant POS: React + Vite + TypeScript frontends, one Node + Express API, PostgreSQL via Prisma.
Built to the 40-day plan in _Dine Central POS — Day-by-Day Build Plan_.

## Layout

```
apps/pos          React POS till; the Kitchen Display is its /kitchen route, KOT printing /print/kot/:id
apps/admin        React back office for owners and managers, served under /manage (menu: dishes, add-ons, combos)
server            Express API, Prisma schema, migrations, seed
packages/shared   Zod schemas + money helpers shared by API and apps
scripts           Dev helpers (local Postgres without Docker)
```

The guest pages (QR menu, loyalty card, feedback) are a small bundle of their own in `apps/pos/src/guest`.

## First run

```bash
npm install                      # also builds packages/shared and generates the Prisma client
cp server/.env.example server/.env   # then put long random strings in the two secrets

# Database: choose one
npm run db:up                    # Docker: Postgres 17 + Redis
npm run db:local                 # No Docker: real Postgres from node_modules, data in .pgdata (keep it running)

npm run db:migrate               # apply migrations
npm run db:seed                  # demo restaurant
npm run dev                      # open http://localhost:5173 (API :4000, admin dev server :5174 behind /manage and /admin)
```

With Docker, also create the test database once: `docker compose exec postgres createdb -U dine dine_central_test`.
`db:local` creates it for you.

### Demo logins (after seeding)

| Who                     | How                                                                   |
| ----------------------- | --------------------------------------------------------------------- |
| Owner (POS or admin)    | `owner@demo.dinecentral.pk` / `demo1234`                              |
| Manager                 | `manager@demo.dinecentral.pk` / `demo1234`, approval PIN `8888`       |
| Cashier · Waiter · Chef | Restaurant `demo`, PIN `1111` · `2222` · `3333`                       |
| Rider · second waiter   | Restaurant `demo`, PIN `4444` · `5555`                                |
| Owner approval PIN      | `9999`: approves discounts, reopened bills, refunds (signs no one in) |

**Everyone uses one address: `http://localhost:5173`.** `/` is the DineLume website (`apps/pos/index.html`, plans and prices from `GET /api/public/plans`); every other page is the app (`apps/pos/app.html`). The sign-in page, `/login`, sends each person to their screen:

| Role            | Lands on                   |
| --------------- | -------------------------- |
| Owner, manager  | Back office `/manage`      |
| Cashier, waiter | Till `/pos`                |
| Chef            | Kitchen Display `/kitchen` |
| Rider           | Their deliveries `/rider`  |

Owners and managers reach the till from the back office sidebar, and the back office from the till's. One sign-in covers both. A device where staff are signed in, or where the till is installed as an app, skips the website and opens the till. Open the Kitchen Display in a second window next to the till to watch tickets arrive.

## Deploy (Vercel + Neon)

Everything runs on one Vercel project; the database is Neon.

| Piece                        | Where                           | Config                                                    |
| ---------------------------- | ------------------------------- | --------------------------------------------------------- |
| Till + back office (one URL) | Vercel static files             | `scripts/build-web.mjs` → `web-dist/`                     |
| API                          | Vercel Function `api/index.mjs` | wraps `server/dist/app.js`; `/api/*` is rewritten to it   |
| Live updates                 | `GET /api/events` (polling)     | `VITE_REALTIME=poll` in `apps/pos/.env.production`        |
| Dish photos                  | Vercel Blob                     | `BLOB_READ_WRITE_TOKEN` (added when a store is connected) |
| PostgreSQL                   | Neon (aws us-east-2)            | `DATABASE_URL` (pooled) + `DIRECT_URL` (migrations)       |

`vercel.json` runs `scripts/vercel-build.mjs`: it builds the web apps and the API, then applies new migrations to Neon (`prisma migrate deploy`, over `DIRECT_URL`). The function runs in `cle1` (Cleveland), next to the Neon database in Ohio.

Vercel Functions cannot keep a WebSocket open, so in production tills and kitchen screens ask `GET /api/events?after=<id>` every 2 seconds (10 seconds in a background tab). Every change is written to the `realtime_events` table, which keeps the last hour. Locally the API is a normal server and Socket.IO is used instead; both carry the same events.

Environment variables (Vercel → Settings → Environment Variables):

| Name                      | Value                                                                                                                                                        |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `DATABASE_URL`            | Neon **pooled** URL (host has `-pooler`), ending `?sslmode=require`                                                                                          |
| `DIRECT_URL`              | the same URL **without** `-pooler` in the host                                                                                                               |
| `JWT_ACCESS_SECRET`       | a long random string                                                                                                                                         |
| `PIN_PEPPER`              | a long random string. **Never change it** once staff have PINs: every PIN stops working                                                                      |
| `CRON_SECRET`             | a long random string (16+ characters). Lets Vercel run the nightly job that stores the day's figures                                                         |
| `PUBLIC_URL`              | optional: the address guests use, e.g. `https://dinecentral.pk`. Used in QR codes and WhatsApp links; without it the request's own address is used           |
| `SECRETS_KEY`             | optional: a long random string that encrypts saved WhatsApp tokens. Without it `PIN_PEPPER` is used. **Never change it** once a WhatsApp number is connected |
| `PLATFORM_ADMIN_EMAIL`    | the sign-in of Dine Central's own panel at `/admin`. Without this and the password the panel does not exist                                                  |
| `PLATFORM_ADMIN_PASSWORD` | its password, 12 or more characters. Changing it signs out everyone who is on the panel                                                                      |
| `STRIPE_SECRET_KEY`       | optional: the Stripe secret key. Usually typed into the super admin panel instead (Payment methods); this is the fallback when the panel has none            |
| `STRIPE_WEBHOOK_SECRET`   | optional: the webhook signing secret, likewise a fallback for the one in the panel                                                                           |

### Card payments (Stripe)

There is no free month for an owner's own sign-up: the chosen plan waits for payment (status `INCOMPLETE`), and the till takes no orders until it is paid. The owner can sign in and set up meanwhile. Accounts DineLume opens from the panel still start with a trial.

Payment methods are set in the super admin panel at `/admin` → **Payment methods**:

- **Card (Stripe).** Paste the secret key and the webhook signing secret. The key is checked with Stripe before it is saved, kept encrypted (with `SECRETS_KEY`, else `PIN_PEPPER`), and never shown again: the panel shows only test or live mode and its last 4 characters. `STRIPE_SECRET_KEY` / `STRIPE_WEBHOOK_SECRET` on Vercel are used only when the panel has none.
- **Bank transfer.** On or off, with the account details owners see. Each transfer is approved under Payments, which starts the plan.

With card payments on:

1. An owner picks a plan at sign-up and is sent to Stripe Checkout. They pay £1 now; Stripe charges the plan price automatically from the next month. Until a card is added the account is `INCOMPLETE`: the owner can sign in and set up, but the till takes no orders.
2. In Stripe → Developers → Webhooks, add the endpoint `https://<your address>/api/billing/webhook` with the events `checkout.session.completed`, `invoice.paid`, `customer.subscription.updated` and `customer.subscription.deleted`. Paste its signing secret into the panel. The panel shows the address with a Copy button.
3. In Stripe → Settings → Billing → Customer portal, activate the portal. The Plan page's "Manage card and invoices" opens it (change card, see invoices, cancel).

Each paid invoice extends the plan and is recorded as an approved card payment. Changing plan on the Plan page charges or credits the difference straight away. Prices are created in Stripe by the app (lookup key `dinelume_<plan>_<pence>_gbp_month`), so changing a plan's price in the panel makes a new Stripe price for new sign-ups. Bank transfer stays available as a backup.

Do not set `NODE_ENV` there: the build needs the dev tools (TypeScript, Prisma CLI). Then Storage → **Blob** → create a store and connect it to the project, which adds `BLOB_READ_WRITE_TOKEN`.

Messages (reminders, feedback, birthdays, campaigns) wait in the `message_jobs` table. On Vercel they are sent while any till or screen is open (the `/api/events` poll checks once a minute per restaurant), and by a daily Vercel cron. To send them on time when no screen is open, point a free pinger (for example cron-job.org) at `GET /api/cron/messages` every 5 minutes with the header `Authorization: Bearer <CRON_SECRET>`.

Load the demo data into Neon once from your machine: `DATABASE_URL="<neon direct url>" npm run db:seed` (this creates the demo owner `owner@demo.dinecentral.pk` / `demo1234`: change it before real use).

## Scripts

| Command                              | Does                                                       |
| ------------------------------------ | ---------------------------------------------------------- |
| `npm run dev`                        | API + POS + admin with hot reload                          |
| `npm test`                           | Money unit tests + API tests (against `dine_central_test`) |
| `npm run typecheck` / `npm run lint` | Type and lint checks                                       |
| `npm run build`                      | Production build of all packages                           |
| `npm run db:reset`                   | Drop, re-migrate and re-seed the dev database              |

## Rules the code keeps

- **Money is an integer number of minor units** (pence; the code still says paisa, from the first market). £4.50 is `450`. Rates are basis points (20% = `2000`). Use the helpers in `packages/shared/src/money.ts`.
- **UK by default.** A new restaurant is in pounds (£), with 20% VAT included in menu prices, on Europe/London time. Each restaurant can change these in settings. Phone numbers are stored the UK way (`07700900123`) and sent to WhatsApp as `447700900123`.
- **Payment methods.** `PAYMENT_METHODS` in `packages/shared/src/schemas/billing.ts`: cash, card, Amex, Apple Pay, Google Pay, Samsung Pay, PayPal, Klarna, Clearpay, Pay by Bank, bank transfer and gift card. Each restaurant picks which ones its till shows (Billing → Settings → Payment methods; cash is always on). JazzCash and EasyPaisa stay in the database enum so bills from before the move keep their method, but they are never offered.
- **Every tenant table has `restaurantId`**, and every query filters by `tenant(req).restaurantId`, which comes from the signed access token and never from the request body.
- **Staff PINs** are stored as HMAC-SHA256 with a server pepper (`PIN_PEPPER`), unique per restaurant, and PIN login is rate-limited.
- **Menu rows are never hard-deleted.** Removing a dish or category sets `isActive = false`, so past orders keep their links.
- **Dish photos** are uploaded as the raw request body to `POST /api/menu/images`, checked by their first bytes (JPG/PNG/WebP, max 2 MB) and stored in Vercel Blob when `BLOB_READ_WRITE_TOKEN` is set (production), otherwise under `server/uploads/<restaurantId>/` (`UPLOAD_DIR`). See `saveImage()` in `server/src/lib/storage.ts`.
- **Bill maths lives in one place:** `calculateTotals()` in `packages/shared/src/cart.ts`. Discount comes off first (shared across lines by value), service charge is a % of the discounted food value, VAT is charged on the discounted amount (or taken out of tax-inclusive prices). Service charge applies to dine-in only.
- **Sold out** hides a dish (and any combo containing it) from `GET /api/menu` on the next read, and open tills are told over the socket at once. Owner, manager, cashier and chef can flip it.
- **Orders are priced by the server.** The till sends ids (dish, size, add-ons, combo); the API looks up names and prices, checks sold-out and add-on rules, and copies them onto the order line so later menu edits never change an open or billed order.
- **Order lines are only ever appended**, and every change to one order runs with its row locked (`SELECT … FOR UPDATE`). A dine-in order locks its table row first, so two waiters starting the same table end up on one order. Order and KOT numbers come from the `counters` table in the same transaction: no repeats, no gaps.
- **KOTs carry only what the kitchen hasn't seen.** Lines start `PENDING`; "Send to kitchen" moves every pending line onto a new KOT. A ticket's status follows its lines (the slowest line decides). Voiding a line the kitchen already has needs a cashier, manager or owner; every void needs a reason.
- **Live updates** use Socket.IO on `/api/socket.io`, one room per restaurant, joined with the access token. Events: `order:changed`, `kot:new`, `kot:changed`, `menu:changed`. Screens refetch on reconnect, so a dropped connection never leaves stale data.
- **Design:** both apps follow the product overview deck (espresso sidebar, ember orange, cream canvas, DM Sans). Theme tokens are in each app's `src/index.css`; `components/ui.tsx` and `icons.tsx` are kept as identical copies in both apps.
- **Bills (Day 11).** "Print bill" sends anything new to the kitchen, then issues the next invoice number from the `counters` table in the same transaction and copies the lines and totals onto the invoice. Pressing it twice (or on two tills) returns the same bill. A billed order is locked; reopening it needs a manager and cancels the bill, which keeps its number so the series never has a gap.
- **Manager approval.** Discounts, reopening a bill and refunds need an owner or manager: their own session, or their 4-digit approval PIN typed on the till (set under Back office → Billing → Settings). Voiding food the kitchen already has also accepts a cashier's PIN. Approval PINs never sign anyone in, and wrong PINs are rate-limited.
- **Payments (Day 12)** need an open cash drawer. A bill takes any number of payments in any mode; cash can be more than owed and the rest is change. When the bill is fully paid the order closes and the table is freed.
- **Split bills (Day 13)** are shares of one invoice: equal (`splitEvenly`) or by item / guest (shares in proportion to each guest's menu value, `allocate`), always adding back to the total to the paisa. Each share prints and pays on its own. Refunds need a manager and cannot exceed what was paid; a cash refund comes out of the drawer.
- **Receipts (Day 14)** print at 80 mm from the till (logo, address, VAT number, breakdown, payments, footer; reprints say DUPLICATE). Each bill has a secret link, `/r/<token>`, that serves the receipt as a PDF (pdf-lib, no sign-in) for WhatsApp / SMS.
- **Cash drawer (Day 15).** One shift is open per restaurant. Expected cash = float + cash taken − cash refunded + pay-ins − pay-outs; closing records the count and the variance (negative = short). Back office → Billing → Day closing shows every shift, money by mode and the tax breakdown for any date.
- **Table map (Day 16).** The till's Tables view shows every table live: free (green), occupied (red), reserved (blue: a booking starts within the hour, or is up to 30 minutes late) and bill printed (amber). The state is worked out from the table's orders and bookings on every read, so it can never drift. Owners and managers set up areas and tables in Back office → Reservations → Floor plan; a table that was ever used is hidden rather than deleted, so old bills keep their table.
- **Reservations (Day 17).** Bookings carry a number (R-0042), party size, time, optional table, source (phone / walk-in / online) and notes, and move Pending → Confirmed → Seated → Completed, or No-show / Cancelled. **Seat** opens an order on the table in one tap (guests and name filled in) and puts it in the order panel; paying the bill completes the booking. A **deposit** is a real payment into the open cash drawer; when the party's bill prints, the deposit moves onto it. Deposits of cancelled or no-show bookings can be refunded with a manager's PIN.
- **Booking calendar (Day 18).** Back office → Calendar: a day as a timeline with a row per table, a week by time slot or by table, and a month, coloured by status. Drag a pending or confirmed booking to move it (with Undo); click an empty space to book there. `GET /api/reservations/calendar` sends slim rows, and only a small overlay redraws during a drag. Dragging works with a mouse or pen; on touch, tap and Edit.
- **Double bookings (Day 19).** A booking holds its table for its length (default: the restaurant's turn time, 90 minutes, set in Back office → Reservations). `lib/availability.ts` refuses any stay that overlaps another pending or confirmed booking or the party sitting there now; back to back is fine. The table row is locked during the check, so two simultaneous bookings cannot both succeed. Both booking forms ask `GET /api/reservations/availability` while being filled in. A party bigger than the table must be accepted on purpose (`allowSmallTable`). Opening a walk-in order from the table map is not checked.
- **Guests (Day 20).** One profile per phone number and restaurant: `normalizePhone` makes `+92 300…`, `0092300…` and `0300…` the same number. Using a number on an order or booking creates or finds the guest. VIP is set by hand; New, Regular (3 visits) and At risk (no visit in 45 days) are worked out on every read. An allergy is read live from the profile, so it shows on the till, the Kitchen Display and the printed KOT of every order by that guest.
- **Takeaway and delivery board (Day 21).** On the till, "Takeaway & delivery" shows New → Preparing → Ready → On the way → Delivered. The stage is worked out (`boardStage`) from the kitchen status of the lines, then the time it left and arrived, so nobody moves cards by hand. The delivery charge is added after tax; no VAT, service charge or discount is worked out on it.
- **Riders (Day 22).** Cash a rider collects is a payment that belongs to no drawer until it is settled. Day closing lists what each rider still holds, separately from the drawer count. Settling puts the cash in the open drawer; a short or extra count becomes a named pay-out or pay-in, and a short one needs a manager's PIN.
- **Food cost (Day 23).** Ingredients are bought in kg, g, L or pcs; recipes are kept in g, ml or pcs, per dish or per size. `recipeCost` rounds once, at the end. Margin is worked out on the price without tax, and a deal costs the sum of its dishes. Add-ons have no recipes yet.
- **Stock (Day 24).** `ingredients.stock` changes only in `moveStock()` (`server/src/lib/stock.ts`), together with a `stock_movements` row, so it always equals the sum of the movements. Sending to the kitchen is the moment of sale: each line takes its recipe (per size; a deal takes every dish in it). A void reverses exactly what was taken, even if the recipe changed since; food the kitchen had already started goes to wastage instead of back on the shelf. Selling is never blocked by stock: below zero means a delivery or a count is missing. The first count of an ingredient is its opening stock.
- **Reminders (Day 24).** The dashboard lists what is at or below its warning level and deliveries that expire within 3 days. Batches are not tracked on every sale: the oldest date is assumed to be used first (`lotsLeft`), and "Used up" or "Throw away" ends a reminder.
- **Purchasing (Day 25).** A purchase order changes no stock; goods received (GRN) do, in parts if needed, with or without an order. Receiving moves the ingredient's cost to the weighted average (`averageCost`), which food cost and stock value then use. Stock value is quantity × that cost, rounded per ingredient; stock below zero is worth nothing.
- **Permissions (Day 26).** `packages/shared/src/permissions.ts` lists what each role may do and the defaults; the owner's changes are stored per restaurant (Back office → Staff → Permissions) and the API checks them on every request. "Approve" permissions can be asked for by anyone on the till with the PIN of someone who has them; "access" ones are not offered at all. Only the owner can change managers and permissions.
- **Attendance and activity log (Day 27).** Staff clock in and out with their PIN on the sign-in page. Voids, discounts, reopened bills and refunds are written to the log in the same transaction as the change: who did it, who approved it, when, and how much. Tips are kept apart from sales.
- **Dashboard (Day 28).** Today's figures come from the same function as day closing, so the two always agree. Without "Sales, reports and activity log" a manager sees the floor and kitchen, not the money.
- **Daily figures (Day 29).** Finished days are added up once and kept in `daily_summaries` (`server/src/lib/daily.ts`); today is always live. The nightly job (`GET /api/cron/daily-summaries` on Vercel, 01:30 UTC; an hourly check on a normal server) fills them in, and a report that finds a day missing fills it itself. Change how a figure is worked out and you must raise `SUMMARY_VERSION`.
- **Reports (Day 30).** Food-cost % is what the ingredients cost when they were used ÷ the sales without tax of the dishes that have a recipe. Excel and PDF exports use the same data as the screen.
- **Floor plan.** Back office → Floor plan draws each floor on a grid: drag tables, add or remove them, turn them, and draw portions (Family hall, Smoking) as named boxes. A table belongs to the portion it stands in. Sizes, places and overlaps are worked out in one file, `packages/shared/src/floor-plan.ts`, used by the till, the back office and the API. A table with an open order or an upcoming booking cannot be removed; one with past orders is hidden, and adding its name again brings it back.
- **Dish photos that come with the app** are in `apps/pos/public/dishes`, listed with photographer and licence in `packages/shared/src/dish-photos.ts`. Most are CC BY or CC BY-SA: the credit shown in the photo library must stay. `suggestDishPhoto` matches a dish by its name and gives none rather than a wrong one.
- **Loyalty (Day 31).** One join code per restaurant (`/j/<slug>`): the guest types their name and number and gets their card (`/c/<secret>`). Points are earned once per bill when it is fully paid: 1 point per £1 of the total without the delivery charge, each point worth 5p (owner can change both). Points only ever move through `addEntry()` in `server/src/lib/loyalty.ts`, with a `loyalty_entries` row, so the balance always equals the ledger. A number that is already a member never shows its card on screen: the link goes to that number on WhatsApp.
- **Tiers and points on the bill (Day 32).** The tier follows points ever earned, so spending points never drops a guest a tier. On the till, **Use points** asks for an amount; `totalsWithPoints()` in `packages/shared/src/loyalty.ts` takes the staff discount off first, then the points, then works out tax, so the screen and the bill agree. Points are taken when the bill prints, given back if the bill is reopened, and given back in proportion on a refund.
- **WhatsApp (Day 33).** Each restaurant connects its own number (WhatsApp Cloud API); the token is stored encrypted (AES-256-GCM, `server/src/lib/secrets.ts`). A business can only start a chat with a template Meta has approved; templates use `{name}`-style words, turned into `{{1}}` when submitted. Every send is written to `message_logs` (Sent, Delivered, Read, Failed, Skipped); without a connection messages are logged as Skipped. A new booking with a phone number gets its confirmation straight away. `WHATSAPP_GRAPH_URL` can point the API at a fake server for tests.
- **Automatic messages (Day 34).** Reminders 24 h and 2 h before a booking, the feedback request after paying, birthday offers and win-back (45 to 180 days away) are rows in `message_jobs`, picked with `FOR UPDATE SKIP LOCKED` so two servers never send one twice. Each is checked again just before sending: a cancelled or moved booking gets no reminder. Offers and campaigns never go to guests who replied STOP or said no on their card; booking messages still do.
- **QR menu (Day 35).** `/m/<slug>` reads the live menu, so sold-out dishes and new prices show on the next load and within seconds on an open page. Each table has its own secret code (`/m/<slug>?table=<code>`); with table ordering switched on, guests can send an order, which waits in the till's **QR orders** inbox. Nothing reaches the kitchen until staff accept it; accepting adds it to the table's open order and sends a KOT. Prices are always taken from the server.
- **Plans (Day 36).** `accessOf()` in `packages/shared/src/subscription.ts` works out from the dates, on every request, what a restaurant may do; nothing has to run at midnight. The 14-day trial opens everything; a paid plan opens its own features and has 3 days' grace after its last day. When it ends, only _starting_ an order is refused (402 `SUBSCRIPTION_ENDED`): open orders can be billed and all data stays readable. Modules outside the plan answer 402 `FEATURE_LOCKED` and keep their data. A new module that belongs to a plan needs `requireFeature()` on its routes and `<Gate>` around its page.
- **Super-admin panel (Day 36).** `/admin` is DineLume's own panel and nothing else: its own sign-in screen, then every restaurant and café, the payments owners report (bank transfer, card, PayPal), plan prices (in pounds) and the payment details shown to owners. It is one login from the environment, separate from restaurant accounts: an owner's token does not open it, and its token opens no restaurant. Approving a payment starts the plan; days left are added to it. Owners' back office lives at `/manage`; an old link to `/admin/<page>` is sent to `/manage/<page>`.
- **Opening accounts from the panel.** "Add restaurant or café" opens an account on a free trial (1 to 90 days) and gives a one-time link (`/welcome/<token>`, 7 days) to send the owner on WhatsApp. The owner chooses the password there, so nobody else ever knows it; only a hash of the link is stored. "New sign-in link" on a restaurant's page replaces a lost link and doubles as a password reset: the old password works until the link is used, then old sessions end. Every account is a restaurant or a café (self-signup asks too) and the panel filters by it.
- **Brand.** The app shows the DineLume logo (`apps/*/public/brand/`: full logo, logo without the tagline, the D alone, each with a `-dark` copy for the espresso sidebar) through the `Logo` component. Headings use Lexend, to match the logo; body text and numbers stay in DM Sans.
- **Setup wizard (Day 37).** `/signup` opens an account and goes to `/manage/setup`: details, tax, menu, tables, staff, test receipt. Each step saves through the normal routes, so it can be left and resumed. The menu import (`packages/shared/src/menu-import.ts`) reads .xlsx, .csv or pasted rows; a sheet with any unreadable row adds nothing and names the rows, and dishes already on the menu are never changed.
- **Migrations must be plain ASCII**: the no-Docker database on Windows does not use UTF-8, so it also cannot store Urdu text. Neon and Docker can.
- **Refresh tokens** are opaque and stored hashed. They rotate on every use; reusing an old one revokes all of that user's sessions.

## Progress

| Day | Build                                                                              | Done when                                                                    | Status |
| --- | ---------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- | ------ |
| 1   | Repo, React + Express + Prisma, Postgres, ESLint/Prettier, health route            | `npm run dev` starts both apps and `/api/health` returns OK                  | ✅     |
| 2   | Schema v1 (tenancy, users, roles, menu, tables) + seed                             | migrate runs clean; seed creates 1 restaurant, 4 users, 20 dishes            | ✅     |
| 3   | Signup, email login, JWT + refresh, PIN login, role middleware                     | A cashier token is refused on an owner-only route (automated test)           | ✅     |
| 4   | Menu API + admin screens: categories, dishes, sizes, photos, tax flag              | Owner adds a category and 5 dishes from the UI                               | ✅     |
| 5   | Modifiers, combos, tags, sold-out toggle, drag-to-sort categories                  | Marking a dish sold out hides it from the menu API instantly                 | ✅     |
| 6   | POS layout: category tabs, item grid, search, cart, order type, touch              | A 10-item order can be built with taps only                                  | ✅     |
| 7   | Cart logic: sizes, add-on popup, qty, notes, combos, tax/service/discount          | Totals match a hand calculation on 5 test orders                             | ✅     |
| 8   | Orders API: create, add to open order, hold/recall, void, table select             | Two waiters can add to the same table's order without overwriting            | ✅     |
| 9   | KOT on "Send to kitchen" with only new items; Socket.IO; 80 mm KOT print           | A second round sends only the new items, not the whole order                 | ✅     |
| 10  | Kitchen Display: tickets, timers, Preparing → Ready → Served, sound                | Chef marks Ready and the waiter's POS updates live                           | ✅     |
| 11  | Bill from order: invoice series, tax breakdown, manager PIN for discount           | Invoice numbers never repeat or skip, even with 2 tills                      | ✅     |
| 12  | Payments: cash with change, card, JazzCash, EasyPaisa, bank; mixed                 | Rs 3,000 paid Rs 2,000 cash + Rs 1,000 JazzCash closes correctly             | ✅     |
| 13  | Split bill equally / by item / by guest; refunds; re-print                         | A 4-way split adds back to the exact bill total, paisa included              | ✅     |
| 14  | 80 mm receipt with logo and footer; PDF link by WhatsApp / SMS                     | Printed receipt fits 80 mm and the PDF link opens on a phone                 | ✅     |
| 15  | Cash drawer: float, pay-in / pay-out, day closing report                           | Day closing shows variance when counted cash is Rs 500 short                 | ✅     |
| 16  | Floor setup (areas, tables, seats); live table map on the till                     | Opening an order turns the table red on every screen                         | ✅     |
| 17  | Reservations: phone / walk-in / online, search and filters, status flow, deposit   | A seated reservation opens an order on its table in one tap                  | ✅     |
| 18  | Booking calendar: day / week / month, by table and time, drag to move              | Week view shows 50 bookings without lag                                      | ✅     |
| 19  | Double-booking rule with turn time, capacity check, alert before save              | Booking a taken table at an overlapping time is blocked with a clear message | ✅     |
| 20  | Guest profiles: auto-created from phone, allergies, tags, order history            | An allergy note shows on the POS and KOT whenever that guest orders          | ✅     |
| 21  | Delivery and takeaway: phone lookup, address book, charge, pickup time, live board | A phone order lands on the board and in the kitchen together                 | ✅     |
| 22  | Riders: assign, out and delivered times, cash settled at day close, ready alert    | Day close shows cash still held by each rider                                | ✅     |
| 23  | Ingredients and recipes: units, unit cost, recipe per dish and size                | Every dish shows its food cost and margin %                                  | ✅     |
| 24  | Automatic stock deduction, reversal on void, low-stock and expiry reminders        | Selling 10 burgers reduces buns by exactly 10                                | ✅     |
| 25  | Suppliers, purchase orders, goods received, wastage, stock count and valuation     | Stock value report matches quantity × cost for 5 checked items               | ✅     |
| 26  | Staff profiles, permission matrix per role, shift roster                           | A waiter cannot give a discount unless the owner allows it                   | ✅     |
| 27  | PIN clock-in / out, sales and tips per person, log of voids, discounts and refunds | Owner sees who voided which item and when                                    | ✅     |
| 28  | Dashboard: today's sales, live table map, kitchen and delivery status; phones      | Dashboard numbers equal the day closing report                               | ✅     |
| 29  | Revenue: daily trend, channels, best and slow dishes, date filter; daily summaries | 90 days of data loads in under 2 seconds                                     | ✅     |
| 30  | Food-cost %, peak hours, payment modes, staff sales; Excel and PDF export          | Food-cost % matches the recipe costs from Day 23                             | ✅     |
| 31  | Loyalty: one QR per restaurant, join with phone number, points on every paid bill  | Paying a Rs 2,500 bill adds 25 points to the right guest                     | ✅     |
| 32  | Tiers (Bronze to Platinum), redeem points at billing, leaderboard                  | Redeeming 200 points reduces the bill and the balance together               | ✅     |
| 33  | WhatsApp Cloud API: number setup, templates, send service, log, booking confirm    | A new booking sends a confirmation within 10 seconds                         | ✅     |
| 34  | Reminders 24 h and 2 h before, feedback, birthday, win-back, campaigns, opt-out    | A test booking 25 hours ahead gets both reminders on time                    | ✅     |
| 35  | Digital QR menu following sold-out and prices; table-QR ordering with approval     | Marking a dish sold out removes it from the QR menu within seconds           | ✅     |
| 36  | SaaS layer: plans, 14-day trial, subscription status, super-admin panel            | An expired trial blocks new orders but keeps data readable                   | ✅     |
| 37  | Setup wizard: details, tax, menu from Excel / CSV, tables, staff, test receipt     | A new restaurant goes from signup to first bill in under 15 minutes          | ✅     |
| 38  | Tests in CI on every push; browser test of order, KOT, bill, day close; isolation  | A failing test stops the change from going live                              | next   |
