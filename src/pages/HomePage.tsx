import { useState } from 'react';
import { Link } from 'react-router-dom';
import {
  ArrowLeftRight,
  ArrowRight,
  BarChart3,
  Coins,
  Moon,
  PieChart,
  ShieldCheck,
  Sun,
  Upload,
  Wallet,
} from 'lucide-react';
import type { SupportedCurrency } from '@shared/types';
import { formatMinor } from '@shared/money';
import { useAuth } from '../lib/authContext';
import { useTheme } from '../lib/theme';

const PREVIEW_CATEGORIES = [
  { name: 'Housing', color: '#334155', spent: 165000, limit: 210000, pct: 79, tone: 'ok' as const },
  { name: 'Groceries', color: '#2563eb', spent: 44745, limit: 64200, pct: 70, tone: 'ok' as const },
  { name: 'Entertainment', color: '#db2777', spent: 12599, limit: 14000, pct: 90, tone: 'warning' as const },
  { name: 'Shopping', color: '#ea580c', spent: 24949, limit: 20000, pct: 125, tone: 'over' as const },
];

const PREVIEW_ENTRIES = [
  { date: 'Dec 26', merchant: 'Credit card payment', meta: 'Main Checking → Card', minor: 85000, kind: 'transfer' as const },
  { date: 'Dec 22', merchant: "Trader Joe's", meta: 'Groceries · Card', minor: -13620, kind: 'expense' as const },
  { date: 'Dec 15', merchant: 'Northstar Payroll', meta: 'Salary · Checking', minor: 310000, kind: 'income' as const },
];

const FEATURES = [
  {
    icon: Wallet,
    title: 'Live account balances',
    description:
      'Track cash, bank, card, and savings accounts with balances computed from opening figures, transactions, refunds, and linked transfers.',
  },
  {
    icon: Coins,
    title: 'Exact minor-unit math',
    description:
      'Every figure is stored and aggregated as integer cents or paisa, defaulting to NPR with instant currency switching.',
  },
  {
    icon: PieChart,
    title: 'Monthly budgets with rollover',
    description:
      'Set category limits per month, carry unspent surplus forward, and surface 80% warning and 100% over-limit alerts automatically.',
  },
  {
    icon: ArrowLeftRight,
    title: 'Atomic paired transfers',
    description:
      'Moving money between accounts records debit and credit legs together and excludes transfers from income and expense totals.',
  },
  {
    icon: Upload,
    title: 'CSV import with deduplication',
    description:
      'Map single-amount or split debit/credit bank statements, catch duplicate entries before import, and undo any batch in one click.',
  },
  {
    icon: BarChart3,
    title: 'Six-month reports & exports',
    description:
      'Compare income versus expense over six months, inspect top merchants and category deltas, and export your own CSV or JSON records.',
  },
];

export function HomePage() {
  const { user, authLoading } = useAuth();
  const { theme, toggleTheme } = useTheme();
  const [previewCurrency, setPreviewCurrency] = useState<SupportedCurrency>('NPR');

  return (
    <div className="min-h-screen flex flex-col bg-[var(--bg)] text-[var(--text-primary)]">
      {/* Quiet top navigation */}
      <header className="sticky top-0 z-30 border-b border-[var(--border)] bg-[var(--bg)]/95 backdrop-blur-sm">
        <div className="mx-auto flex h-14 max-w-[1280px] items-center justify-between px-4 sm:px-6 lg:px-8">
          <Link to="/" className="flex items-center gap-2.5">
            <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-[var(--btn-primary-bg)] text-[var(--btn-primary-text)]">
              <span className="font-mono-num text-xs font-semibold tracking-tight">L</span>
            </div>
            <span className="text-[15px] font-semibold tracking-tight text-[var(--text-primary)]">
              Ledger
            </span>
          </Link>

          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={toggleTheme}
              className="flex h-8 w-8 items-center justify-center rounded-lg text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
              aria-label="Toggle color theme"
            >
              {theme === 'dark' ? (
                <Sun className="h-4 w-4" strokeWidth={1.6} />
              ) : (
                <Moon className="h-4 w-4" strokeWidth={1.6} />
              )}
            </button>

            {!authLoading && user ? (
              <>
                <span className="hidden sm:inline text-xs text-[var(--text-secondary)]">
                  @{user.username}
                </span>
                <Link
                  to="/dashboard"
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-[var(--btn-primary-bg)] px-3.5 text-xs font-medium text-[var(--btn-primary-text)] transition-colors hover:bg-[var(--btn-primary-hover)]"
                >
                  <span>Open dashboard</span>
                  <ArrowRight className="h-3.5 w-3.5" strokeWidth={1.75} />
                </Link>
              </>
            ) : (
              <>
                <Link
                  to="/login"
                  className="px-2 py-1 text-sm font-medium text-[var(--text-secondary)] transition-colors hover:text-[var(--text-primary)]"
                >
                  Sign in
                </Link>
                <Link
                  to="/signup"
                  className="inline-flex h-8 items-center rounded-lg bg-[var(--btn-primary-bg)] px-3.5 text-xs font-medium text-[var(--btn-primary-text)] transition-colors hover:bg-[var(--btn-primary-hover)]"
                >
                  Create account
                </Link>
              </>
            )}
          </div>
        </div>
      </header>

      {/* Split Hero: Editorial Copy + Interactive Ledger Preview */}
      <main className="flex-1">
        <section className="mx-auto max-w-[1280px] px-4 py-12 sm:px-6 sm:py-16 lg:px-8 lg:py-20">
          <div className="grid grid-cols-1 gap-10 lg:grid-cols-12 lg:items-center lg:gap-12">
            {/* Left column */}
            <div className="lg:col-span-5 space-y-6 animate-fade-rise">
              <div className="space-y-4">
                <h1 className="text-3xl sm:text-4xl font-semibold tracking-tight leading-[1.15] text-[var(--text-primary)]">
                  Personal finance ledger built for exact numbers
                </h1>
                <p className="text-base leading-relaxed text-[var(--text-secondary)]">
                  Manage accounts, category budgets with rollover, six-month cash flow reports,
                  and bank CSV imports inside your own private multi-user workspace.
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-3">
                {!authLoading && user ? (
                  <Link
                    to="/dashboard"
                    className="inline-flex h-10 items-center gap-2 rounded-lg bg-[var(--btn-primary-bg)] px-5 text-sm font-medium text-[var(--btn-primary-text)] transition-colors hover:bg-[var(--btn-primary-hover)]"
                  >
                    <span>Go to dashboard</span>
                    <ArrowRight className="h-4 w-4" strokeWidth={1.75} />
                  </Link>
                ) : (
                  <>
                    <Link
                      to="/signup"
                      className="inline-flex h-10 items-center gap-2 rounded-lg bg-[var(--btn-primary-bg)] px-5 text-sm font-medium text-[var(--btn-primary-text)] transition-colors hover:bg-[var(--btn-primary-hover)]"
                    >
                      <span>Create free account</span>
                      <ArrowRight className="h-4 w-4" strokeWidth={1.75} />
                    </Link>
                    <Link
                      to="/login"
                      className="inline-flex h-10 items-center rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-5 text-sm font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--surface-hover)]"
                    >
                      Sign in
                    </Link>
                  </>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-x-5 gap-y-2 pt-2 text-xs text-[var(--text-muted)]">
                <span className="inline-flex items-center gap-1.5">
                  <ShieldCheck className="h-3.5 w-3.5 text-[var(--text-secondary)]" strokeWidth={1.6} />
                  <span>Private per-user data</span>
                </span>
                <span>scrypt password hashing</span>
                <span>One-time recovery codes</span>
              </div>
            </div>

            {/* Right column: Real-data interactive product preview */}
            <div className="lg:col-span-7 animate-fade-rise">
              <div className="rounded-2xl border border-[var(--border-strong)] bg-[var(--surface)] shadow-[var(--shadow-modal)] overflow-hidden">
                {/* Preview chrome bar */}
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border)] bg-[var(--surface-subtle)] px-5 py-3">
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-medium text-[var(--text-primary)]">
                      December 2026
                    </span>
                    <span className="text-xs text-[var(--text-muted)]">· Interactive preview</span>
                  </div>

                  <div
                    className="inline-flex items-center rounded-lg border border-[var(--border)] bg-[var(--surface)] p-0.5 text-[11px]"
                    role="group"
                    aria-label="Preview currency"
                  >
                    {(['NPR', 'USD', 'INR', 'EUR'] as const).map((code) => (
                      <button
                        key={code}
                        type="button"
                        onClick={() => setPreviewCurrency(code)}
                        className={`font-mono-num rounded-md px-2 py-0.5 font-medium transition-colors ${
                          previewCurrency === code
                            ? 'bg-[var(--surface-subtle)] text-[var(--text-primary)]'
                            : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                        }`}
                      >
                        {code}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Preview body */}
                <div className="p-5 space-y-5">
                  {/* 3 KPI blocks */}
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                    <div className="rounded-xl border border-[var(--border)] bg-[var(--surface-subtle)]/60 p-3.5">
                      <p className="text-[11px] text-[var(--text-secondary)]">Total net balance</p>
                      <p className="font-mono-num mt-1 text-base font-semibold text-[var(--text-primary)]">
                        {formatMinor(1533000, previewCurrency)}
                      </p>
                      <p className="mt-1 font-mono-num text-[11px] text-[var(--positive)]">
                        +6.4% vs Nov
                      </p>
                    </div>
                    <div className="rounded-xl border border-[var(--border)] bg-[var(--surface-subtle)]/60 p-3.5">
                      <p className="text-[11px] text-[var(--text-secondary)]">Monthly income</p>
                      <p className="font-mono-num mt-1 text-base font-semibold text-[var(--positive)]">
                        {formatMinor(715000, previewCurrency)}
                      </p>
                      <p className="mt-1 font-mono-num text-[11px] text-[var(--text-muted)]">
                        2 sources
                      </p>
                    </div>
                    <div className="rounded-xl border border-[var(--border)] bg-[var(--surface-subtle)]/60 p-3.5">
                      <p className="text-[11px] text-[var(--text-secondary)]">Monthly expense</p>
                      <p className="font-mono-num mt-1 text-base font-semibold text-[var(--text-primary)]">
                        {formatMinor(291568, previewCurrency)}
                      </p>
                      <p className="mt-1 font-mono-num text-[11px] text-[var(--positive)]">
                        -2.8% vs Nov
                      </p>
                    </div>
                  </div>

                  {/* Budget bars preview */}
                  <div className="space-y-2.5">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-medium text-[var(--text-primary)]">
                        Monthly budgets & alerts
                      </span>
                      <span className="text-[var(--text-muted)]">Rollover active on Groceries</span>
                    </div>
                    <div className="space-y-2.5 rounded-xl border border-[var(--border)] p-3.5">
                      {PREVIEW_CATEGORIES.map((cat) => {
                        const barColor =
                          cat.tone === 'over'
                            ? 'bg-[var(--danger)]'
                            : cat.tone === 'warning'
                              ? 'bg-[var(--warning)]'
                              : 'bg-[var(--positive)]';
                        return (
                          <div key={cat.name} className="space-y-1">
                            <div className="flex items-center justify-between text-xs">
                              <span className="flex items-center gap-2 font-medium text-[var(--text-primary)]">
                                <span
                                  className="h-2 w-2 rounded-full"
                                  style={{ backgroundColor: cat.color }}
                                />
                                <span>{cat.name}</span>
                              </span>
                              <span className="font-mono-num text-[11px] text-[var(--text-secondary)]">
                                {formatMinor(cat.spent, previewCurrency)} /{' '}
                                {formatMinor(cat.limit, previewCurrency)}
                              </span>
                            </div>
                            <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--surface-subtle)]">
                              <div
                                className={`h-full rounded-full ${barColor}`}
                                style={{ width: `${Math.min(100, cat.pct)}%` }}
                              />
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>

                  {/* Recent ledger rows preview */}
                  <div className="divide-y divide-[var(--border)] rounded-xl border border-[var(--border)]">
                    {PREVIEW_ENTRIES.map((row) => (
                      <div
                        key={row.merchant}
                        className="flex items-center justify-between gap-3 px-3.5 py-2.5 text-xs"
                      >
                        <div className="flex items-center gap-3 min-w-0">
                          <span className="font-mono-num text-[var(--text-muted)] w-11 shrink-0">
                            {row.date}
                          </span>
                          <div className="min-w-0">
                            <p className="truncate font-medium text-[var(--text-primary)]">
                              {row.merchant}
                            </p>
                            <p className="truncate text-[11px] text-[var(--text-muted)]">
                              {row.meta}
                            </p>
                          </div>
                        </div>
                        <span
                          className={`font-mono-num font-medium shrink-0 ${
                            row.kind === 'transfer'
                              ? 'text-[var(--transfer)]'
                              : row.kind === 'income'
                                ? 'text-[var(--positive)]'
                                : 'text-[var(--text-primary)]'
                          }`}
                        >
                          {row.kind === 'transfer'
                            ? formatMinor(row.minor, previewCurrency)
                            : formatMinor(row.minor, previewCurrency, { showPlus: true })}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* Core features section */}
        <section className="border-t border-[var(--border)] bg-[var(--surface)]/50">
          <div className="mx-auto max-w-[1280px] px-4 py-14 sm:px-6 lg:px-8">
            <div className="max-w-xl">
              <h2 className="text-lg font-semibold tracking-tight text-[var(--text-primary)]">
                Built around clean accounting rules
              </h2>
              <p className="mt-1 text-sm text-[var(--text-secondary)]">
                New accounts start with default categories and an empty tracker so your numbers
                belong strictly to you.
              </p>
            </div>

            <div className="mt-8 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {FEATURES.map(({ icon: Icon, title, description }) => (
                <div
                  key={title}
                  className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-5 shadow-[var(--shadow-sm)]"
                >
                  <div className="flex h-8 w-8 items-center justify-center rounded-lg border border-[var(--border)] bg-[var(--surface-subtle)] text-[var(--text-secondary)]">
                    <Icon className="h-4 w-4" strokeWidth={1.6} />
                  </div>
                  <h3 className="mt-3.5 text-sm font-semibold text-[var(--text-primary)]">
                    {title}
                  </h3>
                  <p className="mt-1.5 text-xs leading-relaxed text-[var(--text-secondary)]">
                    {description}
                  </p>
                </div>
              ))}
            </div>
          </div>
        </section>
      </main>

      {/* Quiet footer */}
      <footer className="border-t border-[var(--border)] bg-[var(--bg)]">
        <div className="mx-auto flex max-w-[1280px] flex-wrap items-center justify-between gap-4 px-4 py-6 sm:px-6 lg:px-8 text-xs text-[var(--text-muted)]">
          <span>Ledger — Personal Finance Tracker</span>
          <div className="flex items-center gap-4">
            {user ? (
              <Link to="/dashboard" className="hover:text-[var(--text-primary)]">
                Dashboard
              </Link>
            ) : (
              <>
                <Link to="/login" className="hover:text-[var(--text-primary)]">
                  Sign in
                </Link>
                <Link to="/signup" className="hover:text-[var(--text-primary)]">
                  Create account
                </Link>
                <Link to="/reset-password" className="hover:text-[var(--text-primary)]">
                  Recovery code reset
                </Link>
              </>
            )}
          </div>
        </div>
      </footer>
    </div>
  );
}
