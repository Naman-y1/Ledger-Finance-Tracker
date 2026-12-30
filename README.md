# Ledger — Personal Finance Tracker

Multi-user full-stack personal finance tracker built with **React 19**, **TypeScript**, **Tailwind CSS v4**, **Express 5**, and **MySQL** featuring exact integer minor-unit arithmetic (`NPR` default, switchable currency), monthly rollover budgets, interactive light/dark charts, and a 3-step CSV import wizard with duplicate detection and batch undo.

## Features

- **Public Home Page & Multi-User Authentication**
  - Public landing page at `/` with an interactive currency preview (no forced login redirect).
  - Username + password signup, login, logout, change password, and password-confirmed account deletion.
  - Passwords hashed with `crypto.scrypt`; sessions stored hashed (`SHA-256`) in MySQL with `HttpOnly; SameSite=Strict` cookies.
  - Password recovery via **8 one-time recovery codes** shown at signup (no external email or SMS service required) plus code regeneration.
  - Sliding-window rate limiting on signup, login, and password reset (`HTTP 429`).
  - Strict per-user data isolation: every read, edit, delete, and referenced ID (`account_id`, `category_id`, `budget_id`, `batch_id`) is verified against the session's `user_id`.
  - New accounts start with 10 default categories, their own currency preference (`NPR` default), and an empty tracker (optional sample data can be loaded on request).
  - Client offline caches (local/session storage, Cache Storage, IndexedDB) and in-memory state are cleared on logout.
- **Exact Integer Minor-Unit Math**
  - All monetary values are stored as `BIGINT` minor units (paisa/cents) with pure string-to-integer parsing and formatting — zero floating-point rounding drift.
  - Supports `NPR` (`Rs`, default), `USD`, `INR`, `EUR`, `GBP`, `CAD`, `AUD`, and `JPY` globally and per account.
- **Accounts, Categories & Transactions**
  - Live account balances calculated from opening balance, income, expenses, refunds, and linked transfers.
  - Global `Cmd/Ctrl + K` or `N` keyboard shortcut to add transactions from anywhere.
  - Atomic paired transfers sharing a `transfer_group_id`, strictly excluded from income/expense totals; deleting or editing one leg updates both atomically.
  - Searchable, filterable, paginated ledger with inline editing, safe category deletion (reassign or uncategorize existing transactions), and CSV/JSON exports.
- **Monthly Budgets & Rollover**
  - Per-category monthly spending limits with green (`< 80%`), amber (`80%–99%`), and red (`>= 100%`) progress bars.
  - Optional rollover carrying unspent prior-month surplus into the current month's effective limit, plus one-click copy from previous month.
- **Dashboard & Reports**
  - Month-scoped KPIs with month-over-month deltas, clickable Spending by Category donut chart, Budget Alerts (`>= 80%`), and Recent Transactions.
  - Six-month Income vs Expense grouped bar chart, Net Cash Flow trajectory chart, Top 5 Merchants table, and This Month vs Last Month category deltas.
- **3-Step CSV Import Wizard**
  - Upload `.csv` with 20-row preview (plus a built-in sample CSV loader).
  - Auto-detected column mapping for single Amount (with bank/card sign conventions) or split Debit/Credit columns, date formats, and optional Category/Note.
  - Deduplication on `(account_id + date + amount_minor + normalized_merchant)`, historical merchant-keyword category suggestions, row toggles, and one-click batch undo via `import_batch_id`.

## Tech Stack

| Layer | Technology |
| --- | --- |
| Frontend | React 19, TypeScript, Vite, Tailwind CSS v4, React Router v7, Recharts, Lucide React |
| Backend | Node.js 20+, Express 5, TypeScript, Zod |
| Database | MySQL 8.0+ / MariaDB 10.6+ via `mysql2/promise` |
| Testing | Vitest |

## Prerequisites

- **Node.js** `>= 20.0.0` (tested on Node 24)
- **MySQL** `8.0+` (or MariaDB `10.6+`, or Docker Desktop to run the included `docker-compose.yml`)

## Quick Start

### 1. Clone and install dependencies

```bash
git clone https://github.com/<your-username>/<your-repo>.git
cd <your-repo>
npm install
```

### 2. Configure environment variables

Copy `.env.example` to `.env` and update your MySQL credentials:

```bash
cp .env.example .env
```

```env
MYSQL_HOST=127.0.0.1
MYSQL_PORT=3306
MYSQL_USER=root
MYSQL_PASSWORD=your_password
MYSQL_DATABASE=finance_tracker
PORT=3001
# COOKIE_SECURE=true  # Enable when serving over HTTPS
```

*(Alternatively, set a single `DATABASE_URL=mysql://user:pass@127.0.0.1:3306/finance_tracker`.)*

### 3. Start MySQL (optional Docker setup)

If you do not have MySQL installed locally, start a local MySQL 8 container:

```bash
docker compose up -d
```

The server automatically creates the configured database and tables on first start.

### 4. Run the application

```bash
# Development mode (Vite UI on http://localhost:5173 + Express API on http://localhost:3001)
npm run dev
```

Or build and run the production bundle directly on `http://localhost:3001`:

```bash
npm run build
npm start
```

## Available Scripts

| Script | Description |
| --- | --- |
| `npm run dev` | Runs Express API (`tsx watch`) and Vite frontend concurrently |
| `npm run build` | Builds client bundle (`dist/client`) and compiles server (`dist/server`) |
| `npm start` | Runs the compiled production server serving API and built UI |
| `npm run typecheck` | Runs strict TypeScript checks across client, shared, and server |
| `npm test` | Runs Vitest unit and integration tests (uses MySQL if reachable, or offline harness) |
| `npm run claim-data -- --username <name>` | One-time CLI script to assign unclaimed legacy rows (`user_id IS NULL`) to a user |
| `npm run db:backup` | Server-side full MySQL snapshot backup to `backups/` (never exposed in the web app) |
| `npm run db:restore -- --file backups/<file>.json --yes` | Server-side full MySQL restore with automatic pre-restore safety snapshot |

## Testing Against Live MySQL

To require tests to execute strictly against a running MySQL server (creating and dropping an isolated temporary database):

```bash
REQUIRE_MYSQL_TESTS=1 npm test
```

## Project Structure

```text
.
├── shared/                 # Shared TypeScript types, integer money math, calendar dates, Zod schemas
├── server/
│   ├── db/                 # MySQL connection pool, schema bootstrap, default/opt-in user seeding
│   ├── middleware/         # Session auth guard & sliding-window auth rate limiter
│   ├── routes/             # Express API routers (auth, accounts, categories, transactions, budgets, dashboard, reports, imports, settings)
│   ├── services/           # Auth/scrypt, ledger calculations, CSV deduplication engine
│   ├── scripts/            # Server-side CLI tools (claimLegacyData, backupDb, restoreDb)
│   ├── app.ts              # Express app factory
│   └── index.ts            # Production/dev server entrypoint
├── src/
│   ├── components/         # Layout, modals (Transaction, Category, RecoveryCodes, AccountSecurity), UI primitives
│   ├── lib/                # Typed API client, auth/ledger/theme/toast contexts, CSV parser, exports, offline cache clearing
│   └── pages/              # Home, Auth, Dashboard, Transactions, Accounts, Budgets, Reports, Import
└── tests/                  # Money, calendar date, ledger API, and multi-user auth/isolation test suites
```

## Security & Architecture Notes

- **Session-only ownership**: Every protected route derives `userId` strictly from the verified MySQL session cookie — never from request bodies, queries, or URL parameters. All future domain tables (such as goals, recurring items, or receipts) must follow the same `user_id` ownership rule.
- **No web-exposed full DB backups**: Users can export only their own data via `GET /api/settings/export` (or CSV/JSON page exports). Full database backup and restore exist exclusively as server-side CLI scripts.
- **No automatic legacy claiming**: Pre-existing rows with `user_id IS NULL` remain hidden from all accounts until explicitly assigned via `npm run claim-data -- --username <owner>`.

See [SECURITY.md](SECURITY.md) for reporting vulnerabilities and [CONTRIBUTING.md](CONTRIBUTING.md) for contribution guidelines.

## License

Released under the [MIT License](LICENSE).
