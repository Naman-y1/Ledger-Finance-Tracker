import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Archive,
  ArchiveRestore,
  ArrowRightLeft,
  ArrowUpRight,
  Pencil,
  Plus,
  Tags,
  Wallet,
} from 'lucide-react';
import type { AccountType, AccountWithBalance } from '@shared/types';
import {
  SUPPORTED_CURRENCIES,
  minorToInputString,
  parseSignedMoneyToMinor,
} from '@shared/money';
import { useLedger } from '../lib/ledgerContext';
import { api, ApiError } from '../lib/api';
import { useToast } from '../lib/toast';
import { AccountTypeIcon } from '../components/CategoryIcon';
import { Modal } from '../components/ui/Modal';
import { EmptyState } from '../components/ui/EmptyState';
import { SkeletonBox } from '../components/ui/Skeleton';
import { CategoryManagerModal } from '../components/CategoryManagerModal';
import { FxRatesModal } from '../components/FxRatesModal';

const ACCOUNT_TYPES: Array<{ value: AccountType; label: string }> = [
  { value: 'bank', label: 'Bank checking' },
  { value: 'savings', label: 'Savings' },
  { value: 'card', label: 'Credit card' },
  { value: 'cash', label: 'Cash' },
];

export function AccountsPage() {
  const {
    accounts,
    currency: workspaceCurrency,
    formatMoney,
    loadingMeta,
    bumpRevision,
  } = useLedger();
  const toast = useToast();

  const [modalOpen, setModalOpen] = useState(false);
  const [catModalOpen, setCatModalOpen] = useState(false);
  const [fxModalOpen, setFxModalOpen] = useState(false);
  const [editing, setEditing] = useState<AccountWithBalance | null>(null);

  const [name, setName] = useState('');
  const [type, setType] = useState<AccountType>('bank');
  const [currency, setCurrency] = useState<string>(workspaceCurrency);
  const [initialBalance, setInitialBalance] = useState('0.00');
  const [saving, setSaving] = useState(false);
  const [loadingSample, setLoadingSample] = useState(false);
  const [formError, setFormError] = useState('');

  const handleLoadSample = async () => {
    setLoadingSample(true);
    try {
      const res = await api.loadSampleData();
      bumpRevision();
      toast.success(
        `Loaded ${res.accountsCreated} sample accounts and ${res.transactionsCreated} transactions`
      );
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'Could not load sample data');
    } finally {
      setLoadingSample(false);
    }
  };

  const activeAccounts = accounts.filter((a) => !a.is_archived);
  const archivedAccounts = accounts.filter((a) => a.is_archived);

  // Group net balances by currency so multi-currency totals never mix units silently
  const totalsByCurrency = new Map<string, number>();
  for (const acc of activeAccounts) {
    totalsByCurrency.set(
      acc.currency,
      (totalsByCurrency.get(acc.currency) ?? 0) + acc.live_balance_minor
    );
  }

  const openCreate = () => {
    setEditing(null);
    setName('');
    setType('bank');
    setCurrency(workspaceCurrency);
    setInitialBalance('0.00');
    setFormError('');
    setModalOpen(true);
  };

  const openEdit = (acc: AccountWithBalance) => {
    setEditing(acc);
    setName(acc.name);
    setType(acc.type);
    setCurrency(acc.currency);
    setInitialBalance(minorToInputString(acc.initial_balance_minor));
    setFormError('');
    setModalOpen(true);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError('');
    if (!name.trim()) {
      setFormError('Account name is required');
      return;
    }
    const parsedInitial = parseSignedMoneyToMinor(initialBalance);
    if (parsedInitial === null) {
      setFormError('Enter a valid initial balance (e.g. 1250.00 or -320.50)');
      return;
    }

    setSaving(true);
    try {
      if (editing) {
        await api.updateAccount(editing.id, {
          name: name.trim(),
          type,
          currency,
          initial_balance_minor: parsedInitial,
        });
        toast.success(`Updated "${name.trim()}"`);
      } else {
        await api.createAccount({
          name: name.trim(),
          type,
          currency,
          initial_balance_minor: parsedInitial,
        });
        toast.success(`Created "${name.trim()}"`);
      }
      bumpRevision();
      setModalOpen(false);
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : 'Failed to save account';
      setFormError(msg);
      toast.error(msg);
    } finally {
      setSaving(false);
    }
  };

  const handleToggleArchive = async (acc: AccountWithBalance) => {
    try {
      await api.updateAccount(acc.id, { is_archived: !acc.is_archived });
      toast.success(
        acc.is_archived ? `Restored "${acc.name}"` : `Archived "${acc.name}"`
      );
      bumpRevision();
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'Could not update account');
    }
  };

  return (
    <div className="space-y-6 animate-fade-rise">
      {/* Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-[var(--text-primary)]">
            Accounts
          </h1>
          <p className="mt-0.5 text-sm text-[var(--text-secondary)]">
            Live balances derived from opening balance, income, expenses, and transfers
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setFxModalOpen(true)}
            className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-3 text-xs font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--surface-hover)]"
          >
            <ArrowRightLeft className="h-3.5 w-3.5 text-[var(--text-secondary)]" strokeWidth={1.6} />
            <span>FX rates</span>
          </button>
          <button
            type="button"
            onClick={() => setCatModalOpen(true)}
            className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-3 text-xs font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--surface-hover)]"
          >
            <Tags className="h-3.5 w-3.5 text-[var(--text-secondary)]" strokeWidth={1.6} />
            <span>Categories</span>
          </button>
          <button
            type="button"
            onClick={openCreate}
            className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[var(--btn-primary-bg)] px-3.5 text-sm font-medium text-[var(--btn-primary-text)] transition-colors hover:bg-[var(--btn-primary-hover)]"
          >
            <Plus className="h-4 w-4" strokeWidth={1.75} />
            <span>New account</span>
          </button>
        </div>
      </div>

      {/* Combined net balance strip */}
      <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-5 shadow-[var(--shadow-sm)] flex flex-wrap items-center justify-between gap-4">
        <div>
          <p className="text-xs font-medium text-[var(--text-secondary)]">
            Active balances by currency ({activeAccounts.length}{' '}
            {activeAccounts.length === 1 ? 'account' : 'accounts'})
          </p>
          <div className="mt-1.5 flex flex-wrap items-baseline gap-4">
            {totalsByCurrency.size > 0 ? (
              Array.from(totalsByCurrency.entries()).map(([cur, total]) => (
                <span
                  key={cur}
                  className="font-mono-num text-2xl font-semibold tracking-tight text-[var(--text-primary)]"
                >
                  {formatMoney(total, cur)}
                </span>
              ))
            ) : (
              <span className="font-mono-num text-2xl font-semibold text-[var(--text-muted)]">
                {formatMoney(0, workspaceCurrency)}
              </span>
            )}
          </div>
        </div>
        <p className="text-xs text-[var(--text-muted)]">
          Foreign currencies convert into {workspaceCurrency} on Dashboard & Reports via FX snapshots
        </p>
      </div>

      {/* Active accounts grid */}
      {loadingMeta && accounts.length === 0 ? (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
          {[0, 1, 2].map((i) => (
            <SkeletonBox key={i} className="h-44 w-full" />
          ))}
        </div>
      ) : activeAccounts.length > 0 ? (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
          {activeAccounts.map((acc) => {
            const typeLabel =
              ACCOUNT_TYPES.find((t) => t.value === acc.type)?.label ?? acc.type;
            return (
              <div
                key={acc.id}
                className="flex flex-col justify-between rounded-xl border border-[var(--border)] bg-[var(--surface)] p-5 shadow-[var(--shadow-sm)]"
              >
                <div>
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex items-center gap-3 min-w-0">
                      <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-[var(--border)] bg-[var(--surface-subtle)] text-[var(--text-secondary)]">
                        <AccountTypeIcon type={acc.type} className="h-4 w-4" />
                      </div>
                      <div className="min-w-0">
                        <h2 className="truncate text-sm font-semibold text-[var(--text-primary)]">
                          {acc.name}
                        </h2>
                        <p className="text-xs text-[var(--text-muted)]">
                          {typeLabel} · {acc.currency}
                        </p>
                      </div>
                    </div>

                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => openEdit(acc)}
                        className="rounded-md p-1.5 text-[var(--text-muted)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
                        aria-label={`Edit ${acc.name}`}
                      >
                        <Pencil className="h-3.5 w-3.5" strokeWidth={1.6} />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleToggleArchive(acc)}
                        className="rounded-md p-1.5 text-[var(--text-muted)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
                        aria-label={`Archive ${acc.name}`}
                        title="Archive account"
                      >
                        <Archive className="h-3.5 w-3.5" strokeWidth={1.6} />
                      </button>
                    </div>
                  </div>

                  <p
                    className={`font-mono-num mt-5 text-2xl font-semibold tracking-tight ${
                      acc.live_balance_minor < 0
                        ? 'text-[var(--danger)]'
                        : 'text-[var(--text-primary)]'
                    }`}
                  >
                    {formatMoney(acc.live_balance_minor, acc.currency)}
                  </p>
                </div>

                <div className="mt-5 flex items-center justify-between border-t border-[var(--border)] pt-3 text-xs text-[var(--text-muted)]">
                  <span>
                    Opening{' '}
                    <span className="font-mono-num text-[var(--text-secondary)]">
                      {formatMoney(acc.initial_balance_minor, acc.currency)}
                    </span>
                  </span>
                  <Link
                    to={`/transactions?accountId=${encodeURIComponent(acc.id)}`}
                    className="inline-flex items-center gap-1 font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                  >
                    <span>{acc.transaction_count} entries</span>
                    <ArrowUpRight className="h-3.5 w-3.5" strokeWidth={1.6} />
                  </Link>
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)]">
          <EmptyState
            icon={Wallet}
            title="No active accounts"
            description="Create a checking, card, cash, or savings account to start tracking balances."
            action={
              <div className="flex flex-wrap items-center justify-center gap-2">
                <button
                  type="button"
                  onClick={openCreate}
                  className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[var(--btn-primary-bg)] px-4 text-sm font-medium text-[var(--btn-primary-text)]"
                >
                  <Plus className="h-4 w-4" strokeWidth={1.75} />
                  <span>Create account</span>
                </button>
                {accounts.length === 0 && (
                  <button
                    type="button"
                    disabled={loadingSample}
                    onClick={handleLoadSample}
                    className="inline-flex h-9 items-center rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-4 text-sm font-medium text-[var(--text-primary)] hover:bg-[var(--surface-hover)] disabled:opacity-50"
                  >
                    {loadingSample ? 'Loading...' : 'Load sample data'}
                  </button>
                )}
              </div>
            }
          />
        </div>
      )}

      {/* Archived accounts section */}
      {archivedAccounts.length > 0 && (
        <section className="space-y-3">
          <h2 className="text-sm font-medium text-[var(--text-secondary)]">
            Archived accounts ({archivedAccounts.length})
          </h2>
          <div className="divide-y divide-[var(--border)] rounded-xl border border-[var(--border)] bg-[var(--surface)]">
            {archivedAccounts.map((acc) => (
              <div
                key={acc.id}
                className="flex flex-wrap items-center justify-between gap-4 px-5 py-3.5 opacity-80"
              >
                <div className="flex items-center gap-3">
                  <AccountTypeIcon
                    type={acc.type}
                    className="h-4 w-4 text-[var(--text-muted)]"
                  />
                  <div>
                    <p className="text-sm font-medium text-[var(--text-primary)]">
                      {acc.name}
                    </p>
                    <p className="text-xs text-[var(--text-muted)]">
                      {acc.type} · {acc.transaction_count} transactions
                    </p>
                  </div>
                </div>
                <div className="flex items-center gap-4">
                  <span className="font-mono-num text-sm text-[var(--text-secondary)]">
                    {formatMoney(acc.live_balance_minor, acc.currency)}
                  </span>
                  <button
                    type="button"
                    onClick={() => handleToggleArchive(acc)}
                    className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[var(--border-strong)] px-3 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--surface-hover)]"
                  >
                    <ArchiveRestore className="h-3.5 w-3.5" strokeWidth={1.6} />
                    <span>Restore</span>
                  </button>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Create/Edit Account Modal */}
      <Modal
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        title={editing ? 'Edit account' : 'New account'}
        subtitle="Initial balance can be negative for credit card balances"
      >
        <form onSubmit={handleSave} className="space-y-4">
          <div>
            <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1.5">
              Account name
            </label>
            <input
              type="text"
              autoFocus
              placeholder="Main Checking"
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="w-full rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-3 py-2 text-sm text-[var(--text-primary)]"
            />
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1.5">
                Type
              </label>
              <select
                value={type}
                onChange={(e) => setType(e.target.value as AccountType)}
                className="w-full rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-3 py-2 text-sm text-[var(--text-primary)]"
              >
                {ACCOUNT_TYPES.map((t) => (
                  <option key={t.value} value={t.value}>
                    {t.label}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1.5">
                Currency
              </label>
              <select
                value={currency}
                onChange={(e) => setCurrency(e.target.value)}
                className="w-full rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-3 py-2 text-sm text-[var(--text-primary)]"
              >
                {SUPPORTED_CURRENCIES.map((c) => (
                  <option key={c.code} value={c.code}>
                    {c.code} — {c.name} ({c.symbol})
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1.5">
              Initial balance
            </label>
            <input
              type="text"
              inputMode="decimal"
              value={initialBalance}
              onChange={(e) => setInitialBalance(e.target.value)}
              placeholder="0.00"
              className="font-mono-num w-full rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-3 py-2 text-sm text-[var(--text-primary)]"
            />
          </div>

          {formError && (
            <p className="rounded-lg bg-[var(--danger-bg)] px-3 py-2 text-xs text-[var(--danger)]">
              {formError}
            </p>
          )}

          <div className="flex justify-end gap-2 pt-2 border-t border-[var(--border)]">
            <button
              type="button"
              onClick={() => setModalOpen(false)}
              className="h-9 rounded-lg border border-[var(--border-strong)] px-4 text-sm font-medium text-[var(--text-secondary)] hover:bg-[var(--surface-hover)]"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="h-9 rounded-lg bg-[var(--btn-primary-bg)] px-4 text-sm font-medium text-[var(--btn-primary-text)] hover:bg-[var(--btn-primary-hover)] disabled:opacity-50"
            >
              {saving ? 'Saving...' : editing ? 'Save changes' : 'Create account'}
            </button>
          </div>
        </form>
      </Modal>

      <CategoryManagerModal open={catModalOpen} onClose={() => setCatModalOpen(false)} />
      <FxRatesModal open={fxModalOpen} onClose={() => setFxModalOpen(false)} />
    </div>
  );
}
