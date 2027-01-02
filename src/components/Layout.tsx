import React, { useEffect, useState } from 'react';
import { Link, NavLink, useLocation, useNavigate } from 'react-router-dom';
import {
  ArrowLeftRight,
  BarChart3,
  Calendar,
  Coins,
  Hash,
  LayoutDashboard,
  LogOut,
  Mail,
  Menu,
  Moon,
  PieChart,
  Plus,
  Repeat,
  Shield,
  Sun,
  Target,
  Upload,
  Wallet,
  X,
} from 'lucide-react';
import type { SupportedCurrency } from '@shared/types';
import { SUPPORTED_CURRENCIES } from '@shared/money';
import { useTheme } from '../lib/theme';
import { useAuth } from '../lib/authContext';
import { useLedger } from '../lib/ledgerContext';
import { useToast } from '../lib/toast';
import { api, ApiError } from '../lib/api';
import { AccountSecurityModal } from './AccountSecurityModal';

const NAV_ITEMS = [
  { to: '/dashboard', label: 'Dashboard', icon: LayoutDashboard, end: true },
  { to: '/transactions', label: 'Transactions', icon: ArrowLeftRight, end: false },
  { to: '/accounts', label: 'Accounts', icon: Wallet, end: false },
  { to: '/budgets', label: 'Budgets', icon: PieChart, end: false },
  { to: '/recurring', label: 'Recurring', icon: Repeat, end: false },
  { to: '/goals', label: 'Goals', icon: Target, end: false },
  { to: '/reports', label: 'Reports', icon: BarChart3, end: false },
  { to: '/import', label: 'Import', icon: Upload, end: false },
];

export function Layout({ children }: { children: React.ReactNode }) {
  const { theme, toggleTheme } = useTheme();
  const { user, setUser, logout } = useAuth();
  const {
    openAddTransaction,
    currency,
    setCurrency,
    calendarSystem,
    setCalendarSystem,
    numberFormat,
    setNumberFormat,
    updatingCurrency,
  } = useLedger();
  const toast = useToast();
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [securityOpen, setSecurityOpen] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const [emailPromptDismissed, setEmailPromptDismissed] = useState(false);
  const [missingEmailInput, setMissingEmailInput] = useState('');
  const [savingEmail, setSavingEmail] = useState(false);
  const location = useLocation();
  const navigate = useNavigate();

  useEffect(() => {
    setEmailPromptDismissed(false);
    setMissingEmailInput('');
  }, [user?.id]);

  const handleSaveMissingEmail = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = missingEmailInput.trim();
    if (!cleaned || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleaned)) {
      toast.error('Enter a valid email address');
      return;
    }

    setSavingEmail(true);
    try {
      const res = await api.addEmail({ email: cleaned });
      setUser(res.user);
      setMissingEmailInput('');
      toast.success('Email address added');
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'Could not add email address');
    } finally {
      setSavingEmail(false);
    }
  };

  const handleLogout = async () => {
    setLoggingOut(true);
    try {
      await logout();
      toast.info('Signed out and cleared local session data');
      navigate('/', { replace: true });
    } finally {
      setLoggingOut(false);
    }
  };

  const currentNav =
    NAV_ITEMS.find((item) =>
      item.end ? location.pathname === item.to : location.pathname.startsWith(item.to)
    ) ?? NAV_ITEMS[0];

  const renderSidebarContent = (onNavigate?: () => void) => (
    <div className="flex h-full flex-col">
      {/* Brand row */}
      <div className="flex h-14 items-center justify-between px-4 border-b border-[var(--border)]">
        <Link to="/" onClick={onNavigate} className="flex items-center gap-2.5">
          <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-[var(--btn-primary-bg)] text-[var(--btn-primary-text)]">
            <span className="font-mono-num text-xs font-semibold tracking-tight">L</span>
          </div>
          <span className="text-[15px] font-semibold tracking-tight text-[var(--text-primary)]">
            Ledger
          </span>
        </Link>
        {onNavigate && (
          <button
            type="button"
            onClick={onNavigate}
            className="flex h-8 w-8 items-center justify-center rounded-lg text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] lg:hidden"
            aria-label="Close navigation"
          >
            <X className="h-4 w-4" strokeWidth={1.6} />
          </button>
        )}
      </div>

      {/* Quick Add Transaction button */}
      <div className="p-4 pb-3">
        <button
          type="button"
          onClick={() => {
            onNavigate?.();
            openAddTransaction();
          }}
          className="flex w-full items-center justify-between rounded-lg bg-[var(--btn-primary-bg)] px-3 py-2 text-sm font-medium text-[var(--btn-primary-text)] transition-colors hover:bg-[var(--btn-primary-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--surface)]"
        >
          <span className="flex items-center gap-2">
            <Plus className="h-4 w-4" strokeWidth={1.75} />
            <span>Add transaction</span>
          </span>
          <span className="hidden sm:inline-flex items-center gap-1 font-mono-num text-[11px] opacity-80">
            <kbd className="rounded border border-current/25 px-1 py-0.5 leading-none">⌘K</kbd>
          </span>
        </button>
      </div>

      {/* Navigation list */}
      <nav className="flex-1 overflow-y-auto px-3 py-2 space-y-0.5" aria-label="Primary navigation">
        {NAV_ITEMS.map(({ to, label, icon: Icon, end }) => (
          <NavLink
            key={to}
            to={to}
            end={end}
            onClick={onNavigate}
            className={({ isActive }) =>
              `flex h-9 items-center gap-2.5 rounded-lg px-2.5 text-sm transition-colors ${
                isActive
                  ? 'bg-[var(--surface-subtle)] font-medium text-[var(--text-primary)] border border-[var(--border)]'
                  : 'text-[var(--text-secondary)] border border-transparent hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]'
              }`
            }
          >
            <span className="flex w-5 items-center justify-center">
              <Icon className="h-4 w-4" strokeWidth={1.6} />
            </span>
            <span>{label}</span>
          </NavLink>
        ))}
      </nav>

      {/* Footer controls */}
      <div className="border-t border-[var(--border)] p-3 space-y-1.5">
        <label className="flex h-8 w-full items-center justify-between gap-2 rounded-lg px-2.5 text-xs text-[var(--text-secondary)]">
          <span className="flex items-center gap-2 shrink-0">
            <span className="flex w-4 items-center justify-center">
              <Coins className="h-3.5 w-3.5" strokeWidth={1.6} />
            </span>
            <span>Currency</span>
          </span>
          <select
            value={currency}
            disabled={updatingCurrency}
            onChange={(e) => void setCurrency(e.target.value as SupportedCurrency)}
            aria-label="Choose currency"
            className="font-mono-num h-6 rounded-md border border-[var(--border-strong)] bg-[var(--surface-subtle)] px-1.5 text-[11px] font-medium text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] disabled:opacity-50"
          >
            {SUPPORTED_CURRENCIES.map((c) => (
              <option key={c.code} value={c.code}>
                {c.code} ({c.symbol})
              </option>
            ))}
          </select>
        </label>

        {/* Calendar AD / BS toggle */}
        <div className="flex h-8 w-full items-center justify-between gap-2 rounded-lg px-2.5 text-xs text-[var(--text-secondary)]">
          <span className="flex items-center gap-2 shrink-0">
            <span className="flex w-4 items-center justify-center">
              <Calendar className="h-3.5 w-3.5" strokeWidth={1.6} />
            </span>
            <span>Calendar</span>
          </span>
          <div className="inline-flex rounded-md border border-[var(--border-strong)] bg-[var(--surface-subtle)] p-0.5">
            {(['ad', 'bs'] as const).map((cal) => (
              <button
                key={cal}
                type="button"
                disabled={updatingCurrency}
                onClick={() => void setCalendarSystem(cal)}
                className={`rounded px-2 py-0.5 font-mono-num text-[11px] font-medium transition-colors ${
                  calendarSystem === cal
                    ? 'bg-[var(--surface)] text-[var(--text-primary)] shadow-[var(--shadow-sm)]'
                    : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                }`}
              >
                {cal.toUpperCase()}
              </button>
            ))}
          </div>
        </div>

        {/* Lakh/Crore vs Standard number grouping */}
        <div className="flex h-8 w-full items-center justify-between gap-2 rounded-lg px-2.5 text-xs text-[var(--text-secondary)]">
          <span className="flex items-center gap-2 shrink-0">
            <span className="flex w-4 items-center justify-center">
              <Hash className="h-3.5 w-3.5" strokeWidth={1.6} />
            </span>
            <span>Format</span>
          </span>
          <div className="inline-flex rounded-md border border-[var(--border-strong)] bg-[var(--surface-subtle)] p-0.5">
            <button
              type="button"
              disabled={updatingCurrency}
              onClick={() => void setNumberFormat('standard')}
              title="International grouping (125,000.00)"
              className={`rounded px-1.5 py-0.5 font-mono-num text-[11px] font-medium transition-colors ${
                numberFormat === 'standard'
                  ? 'bg-[var(--surface)] text-[var(--text-primary)] shadow-[var(--shadow-sm)]'
                  : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
              }`}
            >
              100k
            </button>
            <button
              type="button"
              disabled={updatingCurrency}
              onClick={() => void setNumberFormat('south_asian')}
              title="Nepali / South Asian Lakh & Crore grouping (1,25,000.00)"
              className={`rounded px-1.5 py-0.5 font-mono-num text-[11px] font-medium transition-colors ${
                numberFormat === 'south_asian'
                  ? 'bg-[var(--surface)] text-[var(--text-primary)] shadow-[var(--shadow-sm)]'
                  : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
              }`}
            >
              Lakh
            </button>
          </div>
        </div>

        <button
          type="button"
          onClick={toggleTheme}
          className="flex h-8 w-full items-center justify-between rounded-lg px-2.5 text-xs text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
          aria-label="Toggle color theme"
        >
          <span className="flex items-center gap-2">
            <span className="flex w-4 items-center justify-center">
              {theme === 'dark' ? (
                <Sun className="h-3.5 w-3.5" strokeWidth={1.6} />
              ) : (
                <Moon className="h-3.5 w-3.5" strokeWidth={1.6} />
              )}
            </span>
            <span>{theme === 'dark' ? 'Light mode' : 'Dark mode'}</span>
          </span>
        </button>

        {user && (
          <div className="mt-1.5 pt-2 border-t border-[var(--border)] flex items-center justify-between gap-2 px-1">
            <button
              type="button"
              onClick={() => {
                onNavigate?.();
                setSecurityOpen(true);
              }}
              className="flex min-w-0 flex-1 items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs transition-colors hover:bg-[var(--surface-hover)]"
              title="Account & security settings"
            >
              <Shield className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" strokeWidth={1.6} />
              <span className="truncate font-medium text-[var(--text-primary)]">
                @{user.username}
              </span>
              {user.totp_enabled && (
                <span className="rounded bg-[var(--positive-bg)] px-1 py-0.5 font-mono-num text-[9px] font-medium text-[var(--positive)]">
                  2FA
                </span>
              )}
            </button>
            <button
              type="button"
              disabled={loggingOut}
              onClick={() => {
                onNavigate?.();
                void handleLogout();
              }}
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-[var(--text-muted)] transition-colors hover:bg-[var(--danger-bg)] hover:text-[var(--danger)] disabled:opacity-50"
              title="Sign out"
              aria-label="Sign out"
            >
              <LogOut className="h-4 w-4" strokeWidth={1.6} />
            </button>
          </div>
        )}
      </div>
    </div>
  );

  return (
    <div className="min-h-screen flex bg-[var(--bg)] text-[var(--text-primary)]">
      {/* Desktop fixed sidebar */}
      <aside className="hidden lg:flex lg:w-[248px] lg:shrink-0 lg:flex-col border-r border-[var(--border)] bg-[var(--surface)] sticky top-0 h-screen">
        {renderSidebarContent()}
      </aside>

      {/* Mobile collapsible drawer */}
      {drawerOpen && (
        <div className="fixed inset-0 z-40 flex lg:hidden">
          <div
            className="fixed inset-0 bg-black/45"
            onClick={() => setDrawerOpen(false)}
          />
          <aside className="relative z-10 w-[264px] max-w-[82vw] bg-[var(--surface)] border-r border-[var(--border)] h-full">
            {renderSidebarContent(() => setDrawerOpen(false))}
          </aside>
        </div>
      )}

      {/* Main content area */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* Mobile top header bar */}
        <header className="sticky top-0 z-30 flex h-14 items-center justify-between border-b border-[var(--border)] bg-[var(--surface)] px-4 lg:hidden">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => setDrawerOpen(true)}
              className="flex h-9 w-9 items-center justify-center rounded-lg text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
              aria-label="Open navigation menu"
            >
              <Menu className="h-5 w-5" strokeWidth={1.6} />
            </button>
            <span className="text-sm font-semibold text-[var(--text-primary)]">
              {currentNav.label}
            </span>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={toggleTheme}
              className="flex h-9 w-9 items-center justify-center rounded-lg text-[var(--text-secondary)] hover:bg-[var(--surface-hover)]"
              aria-label="Toggle color theme"
            >
              {theme === 'dark' ? (
                <Sun className="h-4 w-4" strokeWidth={1.6} />
              ) : (
                <Moon className="h-4 w-4" strokeWidth={1.6} />
              )}
            </button>
            <button
              type="button"
              onClick={() => openAddTransaction()}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[var(--btn-primary-bg)] px-3 text-sm font-medium text-[var(--btn-primary-text)]"
            >
              <Plus className="h-4 w-4" strokeWidth={1.75} />
              <span>Add</span>
            </button>
          </div>
        </header>

        <main className="flex-1 w-full max-w-[1440px] mx-auto px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
          {user && !user.email && !emailPromptDismissed && (
            <div className="mb-6 rounded-xl border border-[var(--border-strong)] bg-[var(--surface)] px-4 py-3.5 shadow-[var(--shadow-sm)]">
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="flex items-start gap-2.5 min-w-0">
                  <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[var(--surface-subtle)] text-[var(--text-primary)] border border-[var(--border)]">
                    <Mail className="h-4 w-4" strokeWidth={1.6} />
                  </div>
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-[var(--text-primary)]">
                      Add your email address
                    </p>
                    <p className="text-xs text-[var(--text-secondary)]">
                      Add an email so you can sign in with either your email or username.
                    </p>
                  </div>
                </div>

                <form
                  onSubmit={handleSaveMissingEmail}
                  className="flex flex-col gap-2 sm:flex-row sm:items-center sm:shrink-0"
                >
                  <input
                    type="email"
                    autoComplete="email"
                    placeholder="you@example.com"
                    value={missingEmailInput}
                    onChange={(e) => setMissingEmailInput(e.target.value)}
                    aria-label="Email address"
                    className="h-9 w-full sm:w-56 rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-3 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                  />
                  <div className="flex items-center gap-2">
                    <button
                      type="submit"
                      disabled={savingEmail || !missingEmailInput.trim()}
                      className="h-9 rounded-lg bg-[var(--btn-primary-bg)] px-3.5 text-xs font-medium text-[var(--btn-primary-text)] hover:bg-[var(--btn-primary-hover)] disabled:opacity-45"
                    >
                      {savingEmail ? 'Saving...' : 'Save email'}
                    </button>
                    <button
                      type="button"
                      onClick={() => setEmailPromptDismissed(true)}
                      className="inline-flex h-9 items-center gap-1 rounded-lg border border-[var(--border)] px-2.5 text-xs text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
                      aria-label="Dismiss email prompt"
                    >
                      <span>Later</span>
                      <X className="h-3.5 w-3.5" strokeWidth={1.6} />
                    </button>
                  </div>
                </form>
              </div>
            </div>
          )}
          {children}
        </main>
      </div>

      <AccountSecurityModal open={securityOpen} onClose={() => setSecurityOpen(false)} />
    </div>
  );
}
