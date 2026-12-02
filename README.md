# Dine Central

Multi-tenant restaurant POS: React + Vite + TypeScript frontends, one Node + Express API, PostgreSQL via Prisma.
Built to the 40-day plan in _Dine Central POS — Day-by-Day Build Plan_.

## Layout

```
apps/pos          React POS till; the Kitchen Display is its /kitchen route, KOT printing /print/kot/:id
apps/admin        React back office for owners and managers, served under /admin (menu: dishes, add-ons, combos)
server            Express API, Prisma schema, migrations, seed
packages/shared   Zod schemas + money helpers shared by API and apps
scripts           Dev helpers (local Postgres without Docker)
```

`apps/menu` (the QR menu) is added on Day 35.

## First run

```bash
npm install                      # also builds packages/shared and generates the Prisma client
cp server/.env.example server/.env   # then put long random strings in the two secrets

# Database: choose one
npm run db:up                    # Docker: Postgres 17 + Redis
npm run db:local                 # No Docker: real Postgres from node_modules, data in .pgdata (keep it running)

npm run db:migrate               # apply migrations
npm run db:seed                  # demo restaurant
npm run dev                      # open http://localhost:5173 (API :4000, admin dev server :5174 behind /admin)
```

With Docker, also create the test database once: `docker compose exec postgres createdb -U dine dine_central_test`.
`db:local` creates it for you.

### Demo logins (after seeding)

| Who                     | How                                             |
| ----------------------- | ----------------------------------------------- |
| Owner (POS or admin)    | `owner@demo.dinecentral.pk` / `demo1234`        |
| Cashier · Waiter · Chef | Restaurant `demo`, PIN `1111` · `2222` · `3333` |

**Everyone uses one address: `http://localhost:5173`.** The sign-in page sends each person to their screen:

| Role            | Lands on                   |
| --------------- | -------------------------- |
| Owner, manager  | Back office `/admin`       |
| Cashier, waiter | Till `/`                   |
| Chef            | Kitchen Display `/kitchen` |

Owners and managers reach the till from the back office sidebar, and the back office from the till's. One sign-in covers both. Open the Kitchen Display in a second window next to the till to watch tickets arrive.

## Deploy (Vercel + Render + Neon)

| Piece                        | Host   | Config                                            |
| ---------------------------- | ------ | ------------------------------------------------- |
| Till + back office (one URL) | Vercel | `vercel.json` → `npm run build:web` → `web-dist/` |
| API + Socket.IO              | Render | `render.yaml` (Blueprint)                         |
| PostgreSQL                   | Neon   | `DATABASE_URL` on Render (direct, not pooled)     |

Vercel forwards `/api/*` to Render, so the browser only ever sees the Vercel address. The live socket connects straight to Render (`VITE_SOCKET_URL` in `apps/pos/.env.production`) because Vercel rewrites cannot carry WebSockets. If Render gives the service a different URL than `https://dine-central-api.onrender.com`, change it in **both** `vercel.json` and `apps/pos/.env.production`.

Render applies migrations on every start (`prisma migrate deploy`). Load the demo data into Neon once from your machine: `DATABASE_URL="<neon url>" npm run db:seed` (this also creates the demo owner `owner@demo.dinecentral.pk` / `demo1234`: change it before real use).

Free Render services sleep after 15 minutes without traffic; the first request then takes up to a minute. Dish photos are stored on Render's disk, which is wiped on every deploy until S3 is set up.

## Scripts

| Command                              | Does                                                       |
| ------------------------------------ | ---------------------------------------------------------- |
| `npm run dev`                        | API + POS + admin with hot reload                          |
| `npm test`                           | Money unit tests + API tests (against `dine_central_test`) |
| `npm run typecheck` / `npm run lint` | Type and lint checks                                       |
| `npm run build`                      | Production build of all packages                           |
| `npm run db:reset`                   | Drop, re-migrate and re-seed the dev database              |

## Rules the code keeps

- **Money is integer paisa.** Rs 450.00 is `45000`. Rates are basis points (16% = `1600`). Use the helpers in `packages/shared/src/money.ts`.
- **Every tenant table has `restaurantId`**, and every query filters by `tenant(req).restaurantId`, which comes from the signed access token and never from the request body.
- **Staff PINs** are stored as HMAC-SHA256 with a server pepper (`PIN_PEPPER`), unique per restaurant, and PIN login is rate-limited.
- **Menu rows are never hard-deleted.** Removing a dish or category sets `isActive = false`, so past orders keep their links.
- **Dish photos** are uploaded as the raw request body to `POST /api/menu/images`, checked by their first bytes (JPG/PNG/WebP, max 2 MB) and stored under `server/uploads/<restaurantId>/` (`UPLOAD_DIR`). S3 goes behind `saveImage()` in `server/src/lib/storage.ts` at deploy time.
- **Bill maths lives in one place:** `calculateTotals()` in `packages/shared/src/cart.ts`. Discount comes off first (shared across lines by value), service charge is a % of the discounted food value, GST is charged on the discounted amount (or taken out of tax-inclusive prices). Service charge applies to dine-in only.
- **Sold out** hides a dish (and any combo containing it) from `GET /api/menu` on the next read, and open tills are told over the socket at once. Owner, manager, cashier and chef can flip it.
- **Orders are priced by the server.** The till sends ids (dish, size, add-ons, combo); the API looks up names and prices, checks sold-out and add-on rules, and copies them onto the order line so later menu edits never change an open or billed order.
- **Order lines are only ever appended**, and every change to one order runs with its row locked (`SELECT … FOR UPDATE`). A dine-in order locks its table row first, so two waiters starting the same table end up on one order. Order and KOT numbers come from the `counters` table in the same transaction: no repeats, no gaps.
- **KOTs carry only what the kitchen hasn't seen.** Lines start `PENDING`; "Send to kitchen" moves every pending line onto a new KOT. A ticket's status follows its lines (the slowest line decides). Voiding a line the kitchen already has needs a cashier, manager or owner; every void needs a reason.
- **Live updates** use Socket.IO on `/api/socket.io`, one room per restaurant, joined with the access token. Events: `order:changed`, `kot:new`, `kot:changed`, `menu:changed`. Screens refetch on reconnect, so a dropped connection never leaves stale data.
- **Design:** both apps follow the product overview deck (espresso sidebar, ember orange, cream canvas, DM Sans). Theme tokens are in each app's `src/index.css`; `components/ui.tsx` and `icons.tsx` are kept as identical copies in both apps.
- **Refresh tokens** are opaque and stored hashed. They rotate on every use; reusing an old one revokes all of that user's sessions.

## Progress

| Day | Build                                                                     | Done when                                                          | Status |
| --- | ------------------------------------------------------------------------- | ------------------------------------------------------------------ | ------ |
| 1   | Repo, React + Express + Prisma, Postgres, ESLint/Prettier, health route   | `npm run dev` starts both apps and `/api/health` returns OK        | ✅     |
| 2   | Schema v1 (tenancy, users, roles, menu, tables) + seed                    | migrate runs clean; seed creates 1 restaurant, 4 users, 20 dishes  | ✅     |
| 3   | Signup, email login, JWT + refresh, PIN login, role middleware            | A cashier token is refused on an owner-only route (automated test) | ✅     |
| 4   | Menu API + admin screens: categories, dishes, sizes, photos, tax flag     | Owner adds a category and 5 dishes from the UI                     | ✅     |
| 5   | Modifiers, combos, tags, sold-out toggle, drag-to-sort categories         | Marking a dish sold out hides it from the menu API instantly       | ✅     |
| 6   | POS layout: category tabs, item grid, search, cart, order type, touch     | A 10-item order can be built with taps only                        | ✅     |
| 7   | Cart logic: sizes, add-on popup, qty, notes, combos, tax/service/discount | Totals match a hand calculation on 5 test orders                   | ✅     |
| 8   | Orders API: create, add to open order, hold/recall, void, table select    | Two waiters can add to the same table's order without overwriting  | ✅     |
| 9   | KOT on "Send to kitchen" with only new items; Socket.IO; 80 mm KOT print  | A second round sends only the new items, not the whole order       | ✅     |
| 10  | Kitchen Display: tickets, timers, Preparing → Ready → Served, sound       | Chef marks Ready and the waiter's POS updates live                 | ✅     |
| 11  | Bill from order: invoice series, tax breakdown, manager PIN for discount  | Invoice numbers never repeat or skip, even with 2 tills            | next   |
