# CertBench

A real, full-stack IT certification mock-exam platform:

- **Frontend** — vanilla JS single-page app (`/public`), no build step.
- **Backend** — Node.js + Express (`server.js`, `/src`).
- **Database** — PostgreSQL, through **Prisma** (`prisma/schema.prisma` defines every table;
  changes go through migrations in `prisma/migrations`). The app's queries are plain SQL run
  through a small helper in `src/db.js`; new code can use the Prisma client directly.
- **Auth** — registration, bcrypt-hashed passwords, email one-time-code login, JWT sessions.
- **Grading** — done entirely server-side. Correct answers are never sent to the browser
  until after you submit, and each user can only see their own results.

This is not a demo shell — it's the real thing, tested end-to-end (registration, OTP
verification with both wrong and correct codes, a full 30-question timed exam, server-side
scoring, and cross-user data isolation) before being handed to you.

> **Requires Node.js 22.18 or newer** and a **PostgreSQL** database (version 14 or newer).
> Locally, the quickest way to get one is Docker:
> `docker run -d --name certbench-pg -e POSTGRES_PASSWORD=postgres -p 5432:5432 postgres:18`
> (or install PostgreSQL from https://www.postgresql.org/download/).

## 1. Run it locally first

```bash
npm install
cp .env.example .env
node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"   # paste into .env as JWT_SECRET
# set DATABASE_URL in .env, e.g. postgresql://postgres:postgres@localhost:5432/certbench
createdb certbench   # or: docker exec certbench-pg createdb -U postgres certbench
npm start            # applies any new migrations, loads the built-in exams on first start: http://localhost:3000
```

**Changing the database structure:** edit `prisma/schema.prisma`, then run
`npm run db:migrate -- --name what-changed`. That writes a new migration into `prisma/migrations`
(commit it) and applies it to your local database. `npm start` (and every deploy) applies pending
migrations with `prisma migrate deploy` before the server starts. Never change tables by hand on the
live database.

```bash
```

Leave `EMAIL_USER` / `EMAIL_PASS` blank in `.env` for now. Without them, the login OTP is
printed to the **server console** and also shown on-screen in a clearly labeled "no email
provider configured" box, so you can fully test the app before setting anything up.

## 2. Get real email delivery working (free, no billing)

1. Use an existing Gmail account, or create a new free one.
2. Turn on 2-Step Verification on that account (required to create an app password):
   https://myaccount.google.com/security
3. Create an app password: https://myaccount.google.com/apppasswords — choose "Mail" as
   the app. Google gives you a 16-character code (looks like `abcd efgh ijkl mnop`).
4. Put them in `.env` (no spaces in the password):
   ```
   EMAIL_USER=youraddress@gmail.com
   EMAIL_PASS=abcdefghijklmnop
   ```
5. Restart the server. OTPs now go out as real emails, and the on-screen fallback box
   disappears automatically.

This costs nothing and Gmail doesn't ask for billing details to create an app password —
just the account itself. Gmail does cap sending at roughly 500 emails/day on a free
personal account, which is plenty for getting started; if you outgrow that, swap in a
free-tier transactional provider (Brevo, Resend) by setting `EMAIL_HOST` / `EMAIL_PORT` /
`EMAIL_SECURE` in `.env` instead — `src/email.js` is the only file that would need touching.

## 2b. Paid enrollment (Razorpay)

Exams can have a price. As shipped, there are 6 exams: Azure Fundamentals (₹499), AWS
Cloud Practitioner (₹599), Google Cloud Platform Fundamentals (₹499), DevOps & CI/CD
Fundamentals (₹449), Software Testing & QA Fundamentals (₹399), and Kubernetes (free) —
change prices (0 = free, no payment step at all) or add entirely new exams in the admin
panel (section 2i). No code changes or re-seeding needed.

With no `RAZORPAY_*` keys set, clicking "Enroll" completes instantly for free — a dev
fallback so you can build and test the whole enroll → unlock-exam flow with zero signup,
same idea as the OTP dev fallback above. This fallback works on a local machine only: on a
live server (`NODE_ENV=production` or Railway) missing keys mean paid exams can't be bought,
rather than becoming free. Set `ALLOW_DEV_PAYMENTS=1` to allow it anyway, e.g. on a staging site.

To take real payments:

1. Sign up at https://dashboard.razorpay.com/signup (email + phone, no business
   documents needed yet).
2. Go to Settings → API Keys → generate **Test Mode** keys first. Put them in `.env`:
   ```
   RAZORPAY_KEY_ID=rzp_test_xxxxxxxxxxxxxxxx
   RAZORPAY_KEY_SECRET=your_test_secret
   ```
3. Restart the server. "Enroll" now opens a real Razorpay Checkout window. Pay with
   [Razorpay's published test card numbers](https://razorpay.com/docs/payments/payments/test-card-details/)
   — still no real money moves in Test Mode.
4. When you're ready to accept real money: complete Razorpay's KYC/business verification
   (PAN, bank account, etc. — this is on Razorpay's site, not in this code), then swap in
   your **Live Mode** key pair in `.env`. Nothing else changes.

Payment verification happens server-side (`src/routes/payments.js`) via HMAC signature
check — the client can't fake a successful payment.

### Plans and passes

What students can buy is set in **Admin → Plans & payments** (table `plans`):

| Plan | Price | Gives |
|---|---|---|
| Pay per test | ₹99 (₹499 shown struck through) | one certificate for 60 days |
| Quarterly | ₹199 | every certificate for the account type, 90 days |
| Half-yearly | ₹399 | every certificate for the account type, 180 days |
| Yearly | ₹599 | every certificate for the account type, 365 days |

Everything is paid once; nothing renews by itself. An exam with a saved price of 0 stays free;
every other exam sells at the Pay per test price (if that plan is switched off, at its own saved
price, with no end date). A pass bought while another is running starts when that one ends.
Purchases made before plans existed have no end date and stay open for good. While "Make all
certificates free" is on, nothing is on sale. Access rules live in `src/access.js`.

### Razorpay webhook (set this up before taking real payments)

Without it, a payment only counts when the student's browser reports back after Checkout, so
someone who closes the tab at the wrong moment pays without getting access.

1. Razorpay Dashboard → Accounts & Settings → Webhooks → Add new webhook.
2. URL: `https://<your site>/api/payments/webhook`. Secret: a long random string.
   Events: `payment.captured`, `order.paid`, `payment.failed`.
3. Put the same secret in `RAZORPAY_WEBHOOK_SECRET` on the server and redeploy.

Each event is checked against its signature, stored once in `payment_events`, and grants access
only if the amount matches the order. Admin → Plans & payments shows the last event received.

## 2c. Practice sets

Each exam now has 5 separate practice sets (30 questions each), drawn from a larger shared
question pool per exam (~49 unique questions) so retaking an exam doesn't mean seeing the
exact same 30 questions again. After enrolling (or immediately, for free exams), the person
picks a set on a new screen before the timer starts; each set tracks its own best score and
attempt count independently.

To add, edit or remove questions, use the admin panel (section 2i): one at a time, or many at
once from a CSV file.

## 2d. Validation rules

Registration enforces (both in the browser and, authoritatively, on the server). The same
rules apply to the admin panel's "Add user" / edit form and to password resets.
- Name: 2-80 characters; letters, single spaces, hyphens, apostrophes and dots (e.g.
  "Mary-Jane O'Neil", "A. B. Kumar"). No digits or other symbols; extra spaces are collapsed.
- Email: standard email format (not restricted to specific providers), max 254 characters
  (64 before the `@`), no leading/trailing/double dots, a real top-level domain (2+ letters).
  Stored lowercase; must not already be registered (case-insensitive).
- Mobile: 10-digit Indian number starting with 6, 7, 8 or 9. A `+91`/`91`/`0` prefix and
  spaces are accepted and stripped. All-same-digit numbers (e.g. 9999999999) are rejected,
  and a number can only be used by one account.
- Username: 3-20 characters, **letters only — no numbers**. Dots or underscores are allowed
  only between letters (no leading/trailing ones, no two in a row). Stored lowercase and
  unique. Reserved names such as `admin`, `root`, `support`, `certbench` are blocked.
  Existing accounts created under older rules can still sign in and be edited.
- Password: 8-64 characters with an uppercase letter, a lowercase letter, a number and a
  special character; no spaces; must not contain the username.
- Every field must be a string; anything else is a clean 400 error (never a server error).
  The form shows each problem under its field and keeps what the user typed.

The rules live in `src/validation.js`; `REG_RULES` in `public/app.js` mirrors them for instant
feedback, so change both together.

### Automated tests

    npm test          # API regression suite (registration, sign-in/OTP, password reset, admin users)
    npm run test:ui   # browser end-to-end tests of the registration form (Playwright, headless Chromium)

Both need a PostgreSQL server (set `TEST_DATABASE_URL`, default
`postgresql://postgres@127.0.0.1:5432/postgres`; the user must be allowed to create databases).
They prepare a template database once, then every test server gets its own throw-away copy, so
they never touch real data.
`test:ui` needs a Chromium build: set `CHROMIUM_PATH`, or run `npx playwright install chromium`.

## 2e. Search, history, and password reset

- **Search bar** on the exam-selection screen filters by name, description, or short label
  as you type — client-side, no server round-trip.
- **"My results"** (top bar, once signed in) shows every completed attempt across every
  exam and set: date, score, pass/fail, with a summary strip (total attempts, passed count,
  average score).
- **"Forgot password?"** (login screen) emails a 6-digit reset code to the account's email,
  using the same email setup as login OTPs (`src/email.js`). It always returns the same
  generic response whether or not the email is registered, so it can't be used to check
  who has an account. Reset codes and login codes are cryptographically separated (a reset
  code can never be used to log in, and vice versa).

## 2f. Exam-taking UI: question palette, skip, and review

The exam screen now has a left-hand sidebar (RBI/SBI-style "question palette") instead of
a plain progress strip — a clickable grid of question numbers, color-coded:
- **Green** — answered
- **Amber** — explicitly skipped
- **Red** — visited but left blank
- **Gray** — not visited yet

Clicking any number jumps straight to that question. A **"Skip question"** button clears
any selected answer and flags the question, distinct from just navigating past it with
Next. A **"Review & submit"** shortcut is available from any question (not just the last
one) and opens a review screen summarizing answered/skipped/blank counts, with a warning
and confirmation if you try to submit with unanswered questions — final submission only
happens from that screen (except on timer expiry, which still auto-submits immediately).

**Timed sections** (e.g. the VITEEE certificate): a certificate can be split into sections, each with
its own timer. Students take one section at a time: the palette shows only that section's questions,
and when its time runs out (or they finish it from the review screen) the next section starts and the
finished one can't be reopened. Results show a score per section. Sections are set up in the admin
panel ("Split each set into timed sections"); each question then belongs to a section.

**Question images**: in the admin panel any question can have an image (a diagram, graph or typed
equation, JPEG/PNG/WebP, resized in the browser, max 1 MB). With an image the question text can be
short or empty. Images are stored in the database and shown in the exam and in the answer breakdown.

## 2g. Installable as an app (Android, iOS, desktop)

CertBench is a Progressive Web App (PWA) — once it's deployed somewhere real (see
section 3), anyone visiting it on Android Chrome gets an "Install app" / "Add to Home
screen" prompt. Installing it gives a real home-screen icon, a full-screen window with
no browser bar, and the app shell (HTML/CSS/JS) still opens from cache when you're
offline. When online it always fetches the latest files first, so updates show up on a
normal refresh — only live exam data, login, and payments require an actual connection. The same works on iOS Safari (Share \u2192 Add to Home Screen) and desktop
Chrome/Edge (an install icon appears in the address bar).

This is **not** the same as a native `.apk` file from the Play Store — no separate app
to compile or submit. If you want an actual Play Store listing later, the next step is
wrapping this same code with [Capacitor](https://capacitorjs.com), which produces a real
Android project from a web app like this — but building that `.apk` requires Android
Studio and the Android SDK on your own machine, which isn't something achievable from
this chat. Happy to generate the Capacitor project scaffolding if/when you want to go
that route.

To change the app icon or name, regenerate the files in `public/icons/` and
`public/manifest.json`.

## 2h. Landing page and contact details

Logged-out visitors see a landing page (nav bar, exam list with real prices, "How it works",
"About", "Contact us"). The Sign in / Register buttons open in a new tab on the website;
inside the installed app they navigate in-app instead.

- **Contact details, the banner message and the About text** are edited in the admin panel
  (**Site settings**), see section 2i. No code changes needed.
- **Exam names and prices** on the landing page come from the server (`/api/exams`), so
  they always match what people are actually charged; change them in the admin panel.
- The "How it works" and "About" text is in `renderLanding()` in `public/app.js`.

## 2i. Admin panel (manage certificates, questions and site text without coding)

Open **`/admin`** on your site (e.g. `http://localhost:3000/admin`). It uses your normal
CertBench login, but only accounts you have made admins can get in.

**One-time setup: make yourself an admin.** There are two ways; use whichever your host allows.

*Option A: `ADMIN_EMAILS` (works on any host, no command line needed).* Recommended once the site is live.
1. Make sure email sending is set up (the `EMAIL_*` settings from step 2). This is required:
   without it the site shows login codes on screen, so the setting is ignored for safety.
2. Register on your live site with the email address you want to be the admin.
3. In your host's dashboard (where you put `JWT_SECRET`), add a variable
   `ADMIN_EMAILS=you@example.com`. Several people: separate with commas.
4. Redeploy/restart. The host's logs should show `[ADMIN] ... ADMIN_EMAILS is ON for: you@example.com`.
   If they say `IGNORED`, email isn't configured yet.
5. Sign in and click **Admin** in the top bar (or go to `/admin`).
To remove someone added this way, delete their address from the variable and redeploy (the
Users screen shows which admins come from this setting, since the panel can't change it).

*Option B: `make-admin` (needs a command line on the server; also the easy way on your own computer).*
1. Register a normal account on the site.
2. On the machine that runs the site (the server can keep running), run
   `npm run make-admin -- yourusername`
3. Reload the site and click **Admin**.
To remove: `npm run make-admin -- theirusername --revoke` (takes effect on their very next click).
Note: on Railway, `railway run` executes on *your* computer, not the server, so it would change a
different database. Use Option A there, or a real shell on the running service.

Either way, admin access can only be granted by whoever controls the server or its settings, never
from the website itself.

**What you can do in the panel**
- **Certificates**: add a new one (name, badge, colour, price, time limit, pass mark), edit it,
  publish it, hide it, or delete it. New certificates start **hidden** until you publish them,
  and every one of the 5 sets must have at least one question first.
- **Questions**: add, edit or delete one at a time, or import many from a CSV file
  (columns: `question, option_a, option_b, option_c, option_d, correct` with correct = A-D).
  A "Download template" button gives you a ready-made file. If any row has a problem, nothing is
  imported and you are told exactly which rows to fix.
- **Users**: search every account (name, email, username or mobile), add a user, edit their
  details, set a new password for someone who is locked out, sign them out of all devices,
  make them an admin or remove their admin access, see their enrolments and results, and
  delete their account.
- **Site settings**: the announcement banner, the About text, and the Contact details.
- **Overview**: student/revenue counts and a log of every admin change (who, what, when).

**Removing access or deleting someone** (Users tab):
- *Remove admin access*: open the user, click **Remove admin access**. They stay a normal student
  and lose the admin panel on their very next click.
- *Delete the account*: open the user, type their username in the Delete box, confirm. Their
  account, results and enrolments are removed and they are signed out everywhere immediately.
  (If they paid, the payment itself stays in your Razorpay dashboard.)
- You can't remove your own admin access or delete your own account from the panel, so nobody
  locks everyone out by accident. Another admin has to do it.
- Resetting a password or deleting an account signs the person out on every device at once.
  Students who reset their own password with "Forgot password?" are also signed out elsewhere.

**Safety rules built in**
- Someone in the middle of an exam is graded on exactly the questions they were given, even if
  you edit, add or delete questions while they are taking it.
- Deleted questions are switched off rather than erased, so past results stay intact.
- A certificate that anyone has **paid** for cannot be deleted; use **Hide** instead (students lose
  access while it's hidden, and all payment and result records are kept).
- Deleting needs the certificate's exact name typed in, plus a confirmation.
- Only add questions you wrote yourself or have the right to use. Copying real exam questions
  breaks the certification providers' rules, and the site tells students its questions are original.

**`npm run seed` no longer overwrites your work**
- On an existing database it only **adds** built-in certificates that are missing. It never changes
  one that already exists.
- `npm run seed -- --update` refreshes the built-in certificates from `src/seed.js` and `src/banks/`, but still skips
  any certificate you have created or edited in the admin panel.
- To start completely fresh, drop and re-create the database, then run `npm start`.
  This erases all accounts, results and admin changes.

## 3. Put it on the actual internet

You need a host that runs a Node process and a PostgreSQL database: **Railway** or **Render**
both offer both. Keep the database on a plan with backups.

### Railway
1. Push this folder to a new GitHub repo.
2. On https://railway.app → New Project → Deploy from GitHub repo.
3. In the service's Variables tab, add `JWT_SECRET`, and the `EMAIL_*` and `RAZORPAY_*`
   values from steps 2 and 2b.
4. Add a **PostgreSQL** service to the project (New → Database → PostgreSQL), then on the
   CertBench service add the variable `DATABASE_URL=${{Postgres.DATABASE_URL}}`. Railway
   auto-detects `npm start`, which applies migrations and starts the server.
   Moving an existing SQLite site across: see `docs/postgres-cutover.md`.
5. Deploy. On the very first start the server loads the built-in exams by itself (the log shows
   `[SETUP] Empty database: loading the built-in exams`). No seed command is needed.
   When a later release adds new built-in exams, the next start loads just those (the log shows
   `[SETUP] Loading N new built-in exam(s)`). Each built-in exam is offered once per database, so
   one you deleted in the admin panel is not brought back.
6. Railway gives you a live `*.up.railway.app` URL immediately — that's your site. Add a
   custom domain under Settings → Domains if you own one.

### Render (equivalent alternative)
1. https://render.com → New → Web Service → connect your repo.
2. Build command: `npm install`. Start command: `npm start`.
3. Create a Render PostgreSQL database and set `DATABASE_URL` to its internal URL.
4. Add the same environment variables as above.
5. Deploy. The built-in exams load automatically on the first start, as above.

Either way, in ~10 minutes you'll have a real HTTPS URL anyone can register, log in with an
emailed code, and take a graded mock exam on.

**Then give yourself the admin panel:** register on the live site, add `ADMIN_EMAILS` with your
email in the host's variables, and redeploy (section 2i, Option A). From then on you manage
certificates, questions and site text at `https://your-site/admin`.

## 4. Operational notes

- **Change `JWT_SECRET`** to your own random value before going live — don't reuse the one
  generated during local testing.
- **Back up the PostgreSQL database** (your host's backups, or `pg_dump`). It holds every
  registered user and every exam attempt.
- **Rate limiting** is already on for `/api/auth/*` (30 requests / 15 min / IP) to blunt
  brute-force login and OTP-guessing attempts; adjust in `server.js` if needed.
- **Adding more exams**: use the admin panel (section 2i). The built-in list is the six exams in
  `src/seed.js` plus the certifications in `src/banks/` (metadata in `index.js`, 150 questions per
  exam in `<slug>.json`, split into 5 sets of 30); adding one there loads it on the next start.
  Sectioned exams such as VITEEE live in `src/banks/sectioned/` (sections and timers in `index.js`,
  one question pool per section in `<slug>.json`).
- **Moving from the old SQLite database**: `scripts/migrate-sqlite-to-postgres.js` copies every
  row into an empty, migrated Postgres database and checks the copy is identical; the server can
  also do this once at start-up (`SQLITE_IMPORT_PATH`). Step by step: `docs/postgres-cutover.md`.

## API summary

| Method | Path | Auth | Purpose |
|---|---|---|---|
| POST | /api/auth/register | – | Create an account |
| POST | /api/auth/login | – | Check password, send OTP, returns `pendingToken` |
| POST | /api/auth/verify-otp | – | Verify code, returns session `token` |
| POST | /api/auth/resend-otp | – | Send a new OTP for a pending login |
| POST | /api/auth/forgot-password | – | Email a password reset code (generic response either way) |
| POST | /api/auth/reset-password | – | Verify reset code and set a new password |
| GET  | /api/auth/me | ✓ | Fetch the signed-in user |
| GET  | /api/exams | (optional) | List exams with price; includes `enrolled` per exam if logged in |
| GET  | /api/exams/:slug/sets | ✓ | List the 5 practice sets for an exam, with your best score/attempts per set |
| POST | /api/exams/:slug/start | ✓ | Start a timed attempt for a chosen set (`{ setNumber: 1-5 }`); 402 if a paid exam isn't enrolled yet |
| POST | /api/exams/attempts/:id/submit | ✓ | Submit answers, graded server-side |
| GET  | /api/exams/attempts/mine | ✓ | Full attempt history across all exams/sets (the "My results" page) |
| GET  | /api/exams/attempts/:id | ✓ | Re-fetch a past result |
| GET  | /api/payments/config | – | Whether a live payment gateway is configured |
| POST | /api/payments/enroll | ✓ | Start enrollment for an exam (free exams enroll instantly) |
| POST | /api/payments/verify | ✓ | Verify a completed Razorpay payment |
| GET  | /api/payments/my-enrollments | ✓ | List the signed-in user's paid exam slugs |
