# Ledger — Personal Finance Tracker

Multi-user full-stack personal finance tracker built with **React 19**, **TypeScript**, **Tailwind CSS v4**, **Express 5**, and **MySQL** featuring exact integer minor-unit arithmetic (`NPR` default, multi-currency FX snapshots), AD ↔ Bikram Sambat (BS) calendar sync, monthly rollover budgets, recurring bills & projections, split transactions with a receipt vault, savings goals, auto-categorization rules, TOTP 2FA, and a 3-step **CSV / Excel (`.xls`, `.xlsx`) / PDF** statement import wizard with duplicate detection and batch undo.

## Features

### Authentication, Privacy & Security
- **Public Landing Page & Multi-User Accounts**: Public home page at `/` with an interactive currency preview (no forced login redirect); username + password signup, login, logout, password change, and password-confirmed account deletion.
- **Hardened Credentials & Sessions**: Passwords and one-time recovery codes hashed with `crypto.scrypt`; opaque 256-bit sessions stored `SHA-256`-hashed in MySQL with `HttpOnly; SameSite=Strict` cookies, 7-day idle timeout, 14-day absolute TTL, and automatic session rotation on password change or 2FA toggle.
- **Optional TOTP 2FA & Recovery Codes**: Authenticator app support (QR SVG + RFC 6238 TOTP) with **8 one-time recovery codes** (no external email/SMS required), 5-attempt challenge lockout, TOTP time-step replay protection, and optional **AES-256-GCM encryption at rest** (`APP_ENCRYPTION_KEY`).
- **Active Sessions Manager & In-App Security Audit Log**: Inspect and revoke active devices individually and review a per-user audit trail of sign-ins, failed 2FA attempts, password changes, recovery code regenerations, and data exports.
- **Defense-in-Depth Web Hardening**: Strict per-user ownership isolation across all 18 user-owned tables, opt-in `TRUST_PROXY` client IP resolution, sliding-window rate limits (auth, 2FA, sensitive mutations, uploads/exports), global security headers & strict CSP (external `/theme-init.js`), CSRF `Origin`/`Sec-Fetch-Site` & `Content-Type` verification, scoped JSON body caps (1 MB default / 16 MB upload routes), generic `500` error masking, and full client offline cache clearing on logout.

### Core Accounting & Regional Depth
- **Exact Integer Minor-Unit Math**: All monetary values stored as `BIGINT` minor units (paisa/cents) with string-to-integer parsing — zero floating-point rounding drift.
- **Multi-Currency & FX Snapshots**: Supports `NPR` (`Rs`, default), `USD`, `INR`, `EUR`, `GBP`, `CAD`, `AUD`, and `JPY` globally and per account, with dated exchange-rate snapshots for consolidated net-worth and dashboard reporting.
- **Nepal-Specific & Regional Tools**:
  - **AD ↔ Bikram Sambat (BS) Calendar Sync**: Toggle Gregorian and BS dates across the ledger, month pickers, budgets, and reports.
  - **Lakh / Crore Formatting Toggle**: Switch between international (`125,000.00`) and South Asian (`1,25,000.00`) grouping, plus UTF-8 BOM CSV exports with formula-injection protection so currency symbols open cleanly in Excel.
  - **Digital Wallet Quick-Log Parsers**: Paste confirmation SMS/email text from **eSewa**, **Khalti**, **connectIPS**, or local banks to pre-fill transactions in one click.

### Ledger, Splits, Receipts & Rules
- **Accounts & Atomic Transfers**: Live balances derived server-side from opening balance, income, expenses, refunds, and paired transfers (`transfer_group_id`) strictly excluded from income/expense totals.
- **Multi-Category Split Transactions & Shared Expenses**: Break a single transaction into child category splits (`sum(splits) === amount_minor`) and tag reimbursable expenses (`Owed` / `Settled` + counterparty).
- **Receipt Vault**: Attach magic-byte-verified JPEG, PNG, WebP, or PDF receipts (5 MB/file, 10/transaction, 100 MB/user quota) with sandboxed CSP serving (`attachment` disposition for PDFs) and automatic disk cleanup on transaction or account deletion.
- **Power-User Ledger Workflows**: Global `Cmd/Ctrl + K` or `N` quick-add shortcut, searchable/filterable paginated table with `LIKE`-escaped queries, **Auto-Categorization Rules**, **Bulk Edit & Multi-Select**, **Statement Reconciliation Mode** (`Uncleared` / `Cleared` / `Reconciled`), safe category deletion (reassigning transactions, splits, and rules), and CSV/JSON exports.

### Planning, Analytics & Statement Import
- **Recurring Transactions & Upcoming Bills**: Daily, weekly, monthly, or last-day-of-month rules (including recurring transfers) that either auto-post or queue in a **Pending Review** inbox, powering Dashboard upcoming bills and projected end-of-month cash flow.
- **Monthly Budgets & Rollover**: Per-category limits with green (`< 80%`), amber (`80%–99%`), and red (`>= 100%`) indicators, optional prior-month surplus rollover, and one-click copy from previous month.
- **Savings Goals & Net Worth Reports**: Target savings buckets linked to accounts or virtual balances, 6–24 month **Net Worth History** (Assets vs Liabilities), 6-month Income vs Expense bar chart, Net Cash Flow trend, Top 5 Merchants, and month-over-month category deltas.
- **3-Step Statement Import Wizard (`.csv`, `.xls`, `.xlsx`, `.pdf`)**:
  - Upload CSV, modern `.xlsx` (OOXML), legacy binary BIFF8 `.xls`, Excel 2003 XML / HTML-table `.xls`, or multi-page text-based `.pdf` bank statements (including rotated landscape PDFs and BS date auto-conversion).
  - Powered by a zero-dependency, ReDoS-free, ZIP-bomb-bounded Excel parser and `pdfjs-dist` layout extractor.
  - Auto-detected column mapping, exact minor-unit deduplication, rule + merchant-history category suggestions, per-row toggles, and one-click batch rollback via `import_batch_id`.

## Tech Stack

| Layer | Technology |
| --- | --- |
| Frontend | React 19, TypeScript, Vite 6, Tailwind CSS v4, React Router v7, Recharts, Lucide React |
| Backend | Node.js 20+, Express 5, TypeScript, Zod 4, `pdfjs-dist`, `qrcode` |
| Database | MySQL 8.0+ / MariaDB 10.6+ via `mysql2/promise` |
| Testing | Vitest 5 (49 automated unit, integration, isolation & security regression tests) |

## Prerequisites

- **Node.js** `>= 20.0.0` (tested on Node 24)
- **MySQL** `8.0+` (or MariaDB `10.6+`)

## Quick Start

### 1. Clone and install dependencies

```bash
git clone https://github.com/Naman-y1/Ledger-Finance-Tracker.git
cd Ledger-Finance-Tracker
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

# Optional production security settings:
# HOST=127.0.0.1
# COOKIE_SECURE=true
# TRUST_PROXY=1
# ALLOWED_ORIGINS=https://ledger.example.com
# APP_ENCRYPTION_KEY=<64-hex-char AES-256-GCM key for encrypting TOTP 2FA secrets at rest>
```

*(Alternatively, set a single `DATABASE_URL=mysql://user:pass@127.0.0.1:3306/finance_tracker`. Generate a 32-byte encryption key with `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`.)*

### 3. Run the application

The server automatically creates the configured MySQL database, tables, and safe idempotent column migrations on first start:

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
| `npm test` | Runs all 7 Vitest suites (49 tests) against isolated temporary MySQL test databases |
| `npm run claim-data -- --username <name>` | One-time CLI script to assign unclaimed legacy rows (`user_id IS NULL`) to a user |
| `npm run db:backup` | Server-side full MySQL snapshot backup to `backups/` with `0600` file permissions |
| `npm run db:restore -- --file backups/<file>.json --yes` | Server-side full MySQL restore with automatic pre-restore safety snapshot |

## Production Deployment Checklist

- Use a dedicated **non-root MySQL user** restricted to the application database only.
- Serve behind HTTPS with `NODE_ENV=production`, `COOKIE_SECURE=true`, `APP_ENCRYPTION_KEY`, and (when behind nginx/Caddy/Cloudflare) `TRUST_PROXY=1` and `ALLOWED_ORIGINS`.
- Keep `backups/` and `uploads/` off public web roots and back up `APP_ENCRYPTION_KEY` securely.

## Project Structure

```text
.
├── public/                 # Static assets (CSP-compliant theme-init.js)
├── shared/                 # Shared types, integer money math, AD/BS calendar, wallet SMS parser, Zod schemas
├── server/
│   ├── db/                 # MySQL connection pool, 19-table schema bootstrap & migrations, user seeding
│   ├── middleware/         # Session auth guard & sliding-window rate limiters
│   ├── routes/             # Express routers (auth, accounts, categories, transactions, budgets, dashboard,
│   │                       #   reports, recurring, goals, fx, receipts, rules, imports, settings)
│   ├── services/           # Auth/scrypt, TOTP 2FA, AES-256-GCM crypto, audit logs, ledger math, recurring,
│   │                       #   goals, FX, rules, receipts, CSV deduplication, pure-TS Excel & PDF statement parsers
│   ├── scripts/            # Server-side CLI tools (claimLegacyData, backupDb, restoreDb)
│   ├── app.ts              # Express app factory (security headers, CSP, CSRF guard, scoped limits, safe errors)
│   └── index.ts            # Production/dev server entrypoint with HTTP timeouts & graceful shutdown
├── src/
│   ├── components/         # Layout, modals (Transaction, Category, RecoveryCodes, AccountSecurity), UI primitives
│   ├── lib/                # Typed API client, auth/ledger/theme/toast contexts, CSV parser, exports, offline wipe
│   └── pages/              # Home, Auth, Dashboard, Transactions, Accounts, Budgets, Recurring, Goals, Reports, Import
└── tests/                  # Money, dates, ledger API, 6-pillar features, statement imports, auth isolation & security audit tests
```
