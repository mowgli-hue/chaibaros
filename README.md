# Chai Bar OS — franchise operations platform

Back office for The Chai Bar and its franchise network: every store, every channel, one
database. v1 = people and stock; Phase 2 = orders, menu, Clover feed, public API, reports.

## Bank & reconciliation (`/bank`)

| Area | What works |
| --- | --- |
| Import | PDF statements (TD, RBC, Scotia, BMO, CIBC layouts via `pdftotext`) and CSV exports; sign inferred from the running balance; duplicates skipped on re-upload; per-entity bank accounts. |
| Categorize | Default rules for Clover / processor deposits, Uber / DoorDash / Skip payouts, Stripe, franchise royalty, payroll, CRA, rent, suppliers, utilities, insurance, fees, loans, marketing, software, repairs, transfers; per-entity custom rules; "make a rule" from any corrected line. |
| Reconcile | Card settlements matched to a store day's card total (locked daily close or sales feed) landing 0–3 days later within 2%; unmatched settlements flagged. |
| Summary | Income vs expense by category per entity for the last 6 months, straight from the bank, transfers excluded. |

## Phase 4 — Marketing engine (`/marketing`)

| Area | What works |
| --- | --- |
| Segments | Built-in: Regulars, Slipping, Lapsed, Never tried App Thru, VIP, Everyone (consented); custom rules (visits, recency, lifetime $, channels used / never used, stores, tier). Counts refresh hourly; only consented, non-STOP customers are ever included. |
| Campaigns | WhatsApp (Meta Cloud API templates), SMS (Twilio, STOP footer), email (Resend). `{{name}}` / `{{code}}` placeholders, test send, send now or schedule, throttled batches via the cron, per-campaign sent/delivered/replied, orders and revenue attributed within 7 days, cost. |
| Automations | Welcome after first order, Nth visit reward, slipping (N days), lapsed, birthday, review ask every Nth visit, never-tried-App-Thru nudge. Cooldown per customer, quiet hours 9 pm–9 am, 100 sends per run. |
| Inbound | Twilio SMS webhook (`/api/webhooks/twilio?brand=`) and WhatsApp Cloud webhook (`/api/webhooks/whatsapp?brand=`): STOP/START handled instantly across channels, replies land in the Inbox, delivery statuses update. |
| Compliance | CASL: consent source + timestamp stored, instant unsubscribe, consent toggle on the customer record with audit. |

With no provider keys set, every message is logged to the server console so the whole flow can be tested in dev.

## Phase 4a — Chai Bar Team: the staff app (`/app`)

Every employee gets their own login and ID on their phone. Installable PWA (Add to Home Screen on iPhone, Install on Android) with push notifications; the same endpoints feed the Vlink native app.

| Screen | What it does |
| --- | --- |
| Home | Today's shift, one-tap clock in / clock out (break + cash tips), latest announcements, counters for shifts, unread chat, training due |
| Shifts | Upcoming shifts by day, open shifts to pick up (manager approves), hours and tips this pay period, weekly availability |
| Chat | Announcements (managers post; "Got it" acknowledgements tracked), one channel per store, Managers channel, direct messages with teammates; pins, photo/link attachments, delete; push on every message |
| Learn | Training modules by category with lessons (text + YouTube/Drive video), progress bar, multiple-choice quiz with pass mark, retry; hands-on modules are signed off by a manager |
| Me | ID badge with employee number (TCB-0001…) and QR, stores, start date; notifications + install; name/mobile/emergency contact/language; store PIN; sign out |

Also: **shift swaps** (offer a shift → teammate covers → manager approves, with pushes at each step) and a **Clock station** (`/kiosk`) for the store iPad — scan the badge QR with the camera or tap a PIN pad; warns when required training is still due.

Manager side (desktop): **Training** (build modules, lessons, quiz as plain text, assign with due date + push, completion matrix with sign-off), **Team IDs** (employee numbers, app installed?, PIN set?, printable badge sheet), and the same chat at `/app/chat`. Standard channels are created automatically for every franchisee and store.

Vlink endpoints: `GET /api/v1/staff/chat`, `GET|POST /api/v1/staff/chat/:id`, `GET /api/v1/staff/training`, `POST /api/v1/staff/training/:id`.

## Phase 3 (loyalty, daily close, staff API)

| Area | What works |
| --- | --- |
| Loyalty | Brand program (points per $, cents per point, min redeem, max % of order, signup/birthday bonus, earn channels). Points earn on completion, reverse on refund, redeem on any order (`redeem_points`), tiers by visits, manual adjustments with audit, liability shown on the Loyalty page. |
| Promo codes | % off, $ off, free item; min subtotal, channel and store limits, first-order-only, once-per-customer, date window, max redemptions. `POST /api/v1/promos/validate` for App Thru's checkout; `promo_code` on order creation applies it atomically. |
| Daily close | Cash drawer open → count (float, paid-outs, deposit) → variance; Z-report by tender and channel; tip pool by hours worked; labour % of net; lock the day (refuses while orders are live); owner can reopen. |
| Accounting | QuickBooks-style balanced journal per store per day (cash, card clearing, aggregator receivable + commission, sales, GST/PST payable, tips payable, platform fees, cash over/short, royalty and ad-fund accruals to the franchisor). `GET /api/export/journal?location=&day=` → CSV. |
| Staff API (Vlink) | `POST /api/v1/staff/auth` (email or phone + PIN → 30-day bearer token, rate-limited), `/me`, `/shifts`, `/clock` (in with GPS / out with break + tips), `/availability` (GET/PUT), `/open-shifts` + `/claim`, `/locations` (managers see sales), `/logout`. Order endpoints accept the staff bearer too, so Vlink can accept/ready orders as a named person. |
| Health | `GET /api/health` for uptime checks. |

## Phase 2 (orders & channels)

| Area | What works |
| --- | --- |
| Order Hub | One live board per store (New → Accepted → Preparing → Ready), tickets colour-tagged by channel, late-order colouring, item-level done, accept with ready time, cancel/refund with reason, counter order entry (POS-lite) with per-item tax, completed-today list and history. Auto-refreshes every 10 s. |
| Menu | Brand master menu (categories, items, modifier groups, tax class, station), per-store price overrides, sold-out toggle that propagates to App Thru / Vlink / Clover, per-channel hiding, recipes for auto-depletion. |
| Public API `/api/v1` | HMAC-signed (`X-Api-Key`, `X-Timestamp`, `X-Signature`): `POST /orders` (idempotent ingestion from App Thru / Vlink / TiffinGo / aggregator bridges), `GET /menu`, `GET /orders` (polling), `POST /orders/:id/status`. Outbound signed webhooks `order.*` with retries. |
| Clover | Connect a store with merchant id + API token, import its catalogue, sync paid orders into the hub (cursor-based), mirror sold-outs back to the register. `GET /api/cron?secret=` runs sync + webhook retries. |
| Customers | One record per phone across every channel/store, visits, lifetime value, consent with source. |
| Reports | Net sales, orders, direct vs aggregator share, commission paid, per-channel columns, royalty and ad-fund due per store (franchisor), CSV export, daily bars. Dashboard shows today / MTD / live orders per store. |
| Tax | Per province (BC GST 5% + PST 7% on `gst_pst` items; AB, SK, MB, ON, QC tables), computed once on the receipt totals. |

## v1 (people & stock)

| Area | What works |
| --- | --- |
| Franchise management | Brand → franchisee organizations → locations. Franchisor sees every store; owners see their org; managers/staff see their stores. Royalty % and ad-fund % on the brand (applied once the sales feed exists). "Add a franchisee" creates the org + first store and emails the owner an activation link. |
| Employee accounts | Email magic-link sign-in (no passwords). Invite by email with role + stores + hourly rate. Roles: franchisor, owner, manager, shift_lead, staff. 4–6 digit PIN for the shared store iPad. Deactivate kills the PIN instantly. Every sensitive change writes `audit_log`. |
| Scheduling | Week grid per store, draft → publish (emails each person their shifts), open-shift board with claims and manager approval, availability per person, BC Employment Standards checks (OT after 8h/day & 40h/week, 2× after 12h, 30-min break after 5h, 8h rest, overlaps, outside availability), live labour-cost estimate. |
| Time clock & timesheets | Clock in/out from phone (`/me`) or by PIN on the store iPad (`/schedule`). Bi-weekly timesheet with regular / OT 1.5× / OT 2× split, declared tips, manager edits with a reason (audited), CSV export for Wagepoint / QBO Payroll. |
| Inventory | Shared ingredient catalogue per franchisee, per-store stock + par levels, weekly count screen, receive / waste / adjust ledger with cost, reorder list, suppliers, stock-on-hand value. |
| Compliance | Required certificates per brand (business licence, health permit, FoodSafe, insurance…), per-store status matrix, expiring-in-30-days and expired flags on the dashboard. |

## Stack

Next.js 16 (App Router, server actions) · TypeScript · Tailwind v4 · Drizzle ORM · Postgres 16 · Auth.js v5 (Resend magic links) · Resend · date-fns · bcryptjs.

## Run locally

```bash
cp .env.example .env.local          # fill DATABASE_URL, AUTH_SECRET (openssl rand -base64 32)
npm install
npx drizzle-kit migrate             # creates all tables
OWNER_EMAIL=you@thechaibar.ca npx tsx scripts/seed.ts   # optional demo data: 3 stores, staff, stock
npm run dev
```

Dev reset: `DATABASE_URL=… ./scripts/reset-db.sh` (drops everything, migrates, seeds 4 stores, a chai menu and 14 days of orders).
The seed prints a demo App Thru API client: key `cb_demo_appthru`, secret `sk_demo_appthru_000…`.


## Employee app (`/app`) — phone + PIN

Staff never need email. A manager adds them on **Staff → Add team member** (name, mobile, PIN, store, role);
they open `https://<host>/app` on their phone, sign in with mobile + PIN (30-day cookie session, `staff_tokens`),
and get five tabs:

| Tab | What it does |
|---|---|
| **Clock** | Pick the store, Clock in / Clock out (break minutes on the way out). Today's / next shift shown. |
| **Shifts** | Upcoming shifts, open shifts to pick up, cover requests, hours this period. |
| **Availability** | Weekly "I can work" grid (day on/off + from/to) + a note. Replaces the old per-row editor. |
| **Report** | Report a problem (category, title, details, urgent). Managers of the store + owners of the entity get push + email instantly; status (Open → Being handled → Resolved, with the manager's note) shows back to the reporter. |
| **Me** | ID badge + QR, employee number, PIN change, notifications, sign out. Chat and Training live under "More". |

Admin side: **Problems** (`/issues`) is the manager inbox — *I'm on it* / *Resolved* with a note / *Reopen*, per store or all stores,
with an open-count badge in the nav. Staff-cookie sessions cannot open admin pages (`requireAdminViewer` sends them back to `/app`);
`src/proxy.ts` sends signed-out visitors of `/app/*` to `/app/login` instead of the admin magic-link page.

## API quick reference

```
ts  = unix seconds
sig = HMAC_SHA256(secret, ts + "." + rawBody)      # GET: rawBody = ""
headers: X-Api-Key: <keyId>  X-Timestamp: <ts>  X-Signature: <sig>

POST /api/v1/orders                 body: see src/lib/orders.ts inboundOrderSchema (idempotency_key required)
GET  /api/v1/menu?location_id=      live menu with store prices + available flags (ETag)
GET  /api/v1/orders?location_id=&since=ISO&status=received,accepted
POST /api/v1/orders/{id}/status     {"status":"ready","ready_by":"ISO","note":"…"}
GET  /api/cron?secret=CRON_SECRET   every 2–5 min: Clover sync + webhook retries
GET  /api/v1/customers/lookup?phone=|email=|external_id=   balance, tier, visits
POST /api/v1/loyalty/quote          {customer_id, subtotal_cents, points?} → redeemable points + discount
POST /api/v1/promos/validate        {code, location_id, subtotal_cents, customer_id?, item_skus?}

Staff (Vlink) — same app signature PLUS  Authorization: Bearer <staff token>:
POST /api/v1/staff/auth             {identifier, pin, device?} → {token, user}
GET  /api/v1/staff/me | /shifts?from&to | /open-shifts | /availability | /locations
POST /api/v1/staff/clock            {action:"in",location_id,lat?,lng?} | {action:"out",break_min?,tips_cents?}
PUT  /api/v1/staff/availability     {availability:[{weekday,start_min,end_min}]}
POST /api/v1/staff/open-shifts/{id}/claim · POST /api/v1/staff/logout
```
Outbound webhooks: `POST <webhookUrl>` with `X-Chaibar-Signature = HMAC_SHA256(secret, body)`, events `order.received … order.refunded`.

With no `RESEND_API_KEY`, sign-in links and invites are printed to the terminal instead of emailed.
Sign in with the `OWNER_EMAIL` you seeded (franchisor + owner). Seeded store PIN for everyone: `1234`.

## Deploy

### First boot in production

The start command runs `drizzle-kit migrate`, then `npm run db:bootstrap`, then `next start`.
`bootstrap` is idempotent: on an empty database it creates The Chai Bar brand, the three
franchisee entities (1523025 / 1601813 / 1569981 B.C. Ltd.), the four stores, the owner
account (`OWNER_EMAIL`, default mowgli@junglelabsworld.com) as franchisor + owner, standard
chat channels, the Chai Club loyalty program and two starter training modules. No demo data —
run `npm run db:seed` only on a dev database.

Sign in with a magic link to `OWNER_EMAIL`. With `RESEND_API_KEY` unset the link is printed in
the deploy logs instead of emailed; set a Resend key + verified `EMAIL_FROM` domain for real mail.
 (Railway + Vercel, or Railway only)

1. Railway: add a Postgres service; copy `DATABASE_URL`.
2. Set env vars: `DATABASE_URL`, `AUTH_SECRET`, `AUTH_URL` (your public URL), `RESEND_API_KEY`, `EMAIL_FROM` (verified domain in Resend), `APP_NAME`.
3. Run `npx drizzle-kit migrate` once against the production DB (Railway shell or a one-off job).
4. Deploy the Next app (Vercel or a Railway service running `npm run build && npm start`).
5. First person to sign in with no invite is sent to `/onboarding` to create the brand. After that, everyone else must be invited.

## Project layout

```
src/db/schema.ts        all tables + relations (tenancy, people, scheduling, inventory, compliance, audit)
src/auth.ts             Auth.js config (magic link, invite-gated sign-in)
src/lib/access.ts       who can see / manage what (viewer scope, role rank, assert helpers)
src/lib/rules.ts        BC scheduling rules + labour cost
src/actions/*.ts        server actions: staff, schedule, inventory, franchise, compliance, onboarding
src/app/(app)/*         pages: dashboard, brand, locations, staff, schedule, me, timesheets, inventory, compliance
scripts/seed.ts         demo data
drizzle/                SQL migrations
```

## Roadmap (same database)

Phase 2 ✅ order hub + menu + Clover feed + API → Phase 3 ✅ loyalty + promos + daily close + journal + staff API → Phase 4a ✅ staff app (clock, shifts, chat, training, IDs) → Phase 4 ✅ marketing engine → Phase 5 counter POS + Stripe Terminal + direct delivery-app APIs → Phase 6 multi-tenant billing for the franchise network. See the spec doc "Chai Bar OS — Custom Restaurant CRM & Operations Platform Spec".

## Deploy — one click once accounts exist

**Railway (all-in-one, recommended to start):** New project → add **Postgres** → add a service from this GitHub repo. Railway detects `Dockerfile` + `railway.json`; the start command runs migrations then serves. Set variables: `DATABASE_URL` (reference the Postgres service), `AUTH_SECRET`, `AUTH_URL` (the Railway public URL), `RESEND_API_KEY`, `EMAIL_FROM`, `CRON_SECRET`, `VAPID_*`. Add a Railway **cron service** (or a GitHub Actions schedule) hitting `GET $AUTH_URL/api/cron?secret=$CRON_SECRET` every 5 minutes.

**Vercel (web) + Railway (Postgres):** import the repo on Vercel, set the same variables, keep `vercel.json` — it registers the 5-minute cron for you. Run `npm run db:migrate` once against the Railway database.

**Custom domain:** point `team.thechaibar.ca` (staff app) and `os.thechaibar.ca` (admin) at the same deployment; set `AUTH_URL` to the primary one.

CI (`.github/workflows/ci.yml`) typechecks, lints, migrates against a throwaway Postgres, seeds, builds and smoke-tests `/api/health` on every push.
