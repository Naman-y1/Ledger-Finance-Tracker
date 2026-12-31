import { useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Download,
  Paperclip,
  Pencil,
  Plus,
  Receipt,
  Scale,
  Search,
  SlidersHorizontal,
  Sparkles,
  Split,
  Tags,
  Trash2,
  X,
} from 'lucide-react';
import type {
  PaginatedTransactions,
  ReconciliationStatus,
  ReimbursementStatus,
  TransactionDetail,
  TransactionType,
} from '@shared/types';
import { getTodayDate, isValidDateString } from '@shared/dates';
import {
  minorToInputString,
  parsePositiveMoneyToMinor,
  parseSignedMoneyToMinor,
} from '@shared/money';
import { api, ApiError } from '../lib/api';
import { useLedger } from '../lib/ledgerContext';
import { useToast } from '../lib/toast';
import { exportTransactionsCsv, exportTransactionsJson } from '../lib/export';
import { CategoryIcon } from '../components/CategoryIcon';
import { EmptyState } from '../components/ui/EmptyState';
import { TableSkeleton } from '../components/ui/Skeleton';
import { Modal } from '../components/ui/Modal';
import { CategoryManagerModal } from '../components/CategoryManagerModal';
import { RulesManagerModal } from '../components/RulesManagerModal';
import { ReceiptsModal } from '../components/ReceiptsModal';

interface InlineDraft {
  id: string;
  date: string;
  merchant: string;
  note: string;
  account_id: string;
  category_id: string;
  amount: string;
  is_refund: boolean;
}

export function TransactionsPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const {
    accounts,
    activeAccounts,
    categories,
    formatMoney,
    formatDate,
    revision,
    bumpRevision,
    openAddTransaction,
  } = useLedger();
  const toast = useToast();

  const [search, setSearch] = useState(searchParams.get('search') ?? '');
  const [accountId, setAccountId] = useState(searchParams.get('accountId') ?? '');
  const [categoryId, setCategoryId] = useState(searchParams.get('categoryId') ?? '');
  const [typeFilter, setTypeFilter] = useState<TransactionType | ''>(
    (searchParams.get('type') as TransactionType | null) ?? ''
  );
  const [reconFilter, setReconFilter] = useState<ReconciliationStatus | ''>(
    (searchParams.get('reconciliationStatus') as ReconciliationStatus | null) ?? ''
  );
  const [reimbFilter, setReimbFilter] = useState<ReimbursementStatus | ''>(
    (searchParams.get('reimbursementStatus') as ReimbursementStatus | null) ?? ''
  );
  const [tagFilter, setTagFilter] = useState(searchParams.get('tag') ?? '');
  const [fromDate, setFromDate] = useState(searchParams.get('from') ?? '');
  const [toDate, setToDate] = useState(searchParams.get('to') ?? '');
  const [page, setPage] = useState(1);
  const pageSize = 20;

  const [data, setData] = useState<PaginatedTransactions | null>(null);
  const [loading, setLoading] = useState(true);
  const [exporting, setExporting] = useState(false);

  // Multi-select & Bulk edit
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [bulkCategoryId, setBulkCategoryId] = useState('');
  const [bulkTagInput, setBulkTagInput] = useState('');
  const [bulkBusy, setBulkBusy] = useState(false);

  // Reconciliation Mode
  const [reconcileOpen, setReconcileOpen] = useState(false);
  const [recAccountId, setRecAccountId] = useState('');
  const [recDate, setRecDate] = useState(getTodayDate());
  const [recBalanceInput, setRecBalanceInput] = useState('');
  const [recEntries, setRecEntries] = useState<TransactionDetail[]>([]);
  const [recCheckedIds, setRecCheckedIds] = useState<Set<string>>(new Set());
  const [recLoading, setRecLoading] = useState(false);
  const [recFinishing, setRecFinishing] = useState(false);

  const [inlineDraft, setInlineDraft] = useState<InlineDraft | null>(null);
  const [savingInline, setSavingInline] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<TransactionDetail | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [catModalOpen, setCatModalOpen] = useState(false);
  const [rulesModalOpen, setRulesModalOpen] = useState(false);
  const [receiptTarget, setReceiptTarget] = useState<TransactionDetail | null>(null);

  // Sync URL query params back into local state
  useEffect(() => {
    setSearch(searchParams.get('search') ?? '');
    setAccountId(searchParams.get('accountId') ?? '');
    setCategoryId(searchParams.get('categoryId') ?? '');
    setTypeFilter((searchParams.get('type') as TransactionType | null) ?? '');
    setReconFilter(
      (searchParams.get('reconciliationStatus') as ReconciliationStatus | null) ?? ''
    );
    setReimbFilter(
      (searchParams.get('reimbursementStatus') as ReimbursementStatus | null) ?? ''
    );
    setTagFilter(searchParams.get('tag') ?? '');
    setFromDate(searchParams.get('from') ?? '');
    setToDate(searchParams.get('to') ?? '');
    setPage(1);
  }, [searchParams]);

  const updateUrlParam = (key: string, value: string) => {
    const next = new URLSearchParams(searchParams);
    if (value) next.set(key, value);
    else next.delete(key);
    setSearchParams(next, { replace: true });
    setPage(1);
  };

  useEffect(() => {
    let active = true;
    setLoading(true);
    const timer = window.setTimeout(() => {
      api
        .getTransactions({
          search: search.trim() || undefined,
          accountId: accountId || undefined,
          categoryId: categoryId || undefined,
          type: typeFilter || undefined,
          reconciliationStatus: reconFilter || undefined,
          reimbursementStatus: reimbFilter || undefined,
          tag: tagFilter.trim() || undefined,
          from: fromDate || undefined,
          to: toDate || undefined,
          page,
          pageSize,
        })
        .then((res) => {
          if (active) {
            setData(res);
            setSelectedIds(new Set());
          }
        })
        .catch(() => {
          if (active) setData(null);
        })
        .finally(() => {
          if (active) setLoading(false);
        });
    }, 120);

    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [
    search,
    accountId,
    categoryId,
    typeFilter,
    reconFilter,
    reimbFilter,
    tagFilter,
    fromDate,
    toDate,
    page,
    revision,
  ]);

  // Load account transactions up to statement date when Reconciliation Mode is open
  const loadReconcileEntries = useCallback(async () => {
    if (!reconcileOpen || !recAccountId || !isValidDateString(recDate)) {
      setRecEntries([]);
      return;
    }
    setRecLoading(true);
    try {
      const res = await api.getTransactions({
        accountId: recAccountId,
        to: recDate,
        page: 1,
        pageSize: 500,
      });
      setRecEntries(res.items);
      setRecCheckedIds(
        new Set(
          res.items
            .filter((t) => t.reconciliation_status !== 'uncleared')
            .map((t) => t.id)
        )
      );
    } catch {
      setRecEntries([]);
    } finally {
      setRecLoading(false);
    }
  }, [reconcileOpen, recAccountId, recDate]);

  useEffect(() => {
    if (reconcileOpen && !recAccountId && activeAccounts.length > 0) {
      setRecAccountId(activeAccounts[0].id);
    }
  }, [reconcileOpen, recAccountId, activeAccounts]);

  useEffect(() => {
    void loadReconcileEntries();
  }, [loadReconcileEntries, revision]);

  const recAccount = accounts.find((a) => a.id === recAccountId);
  const recClearedBalanceMinor = (() => {
    if (!recAccount) return 0;
    let bal = recAccount.initial_balance_minor;
    for (const tx of recEntries) {
      if (!recCheckedIds.has(tx.id)) continue;
      const isCredit =
        tx.type === 'income' ||
        (tx.type === 'expense' && tx.is_refund) ||
        (tx.type === 'transfer' && tx.transfer_direction === 'in');
      bal += isCredit ? tx.amount_minor : -tx.amount_minor;
    }
    return bal;
  })();
  const parsedStatementMinor = parseSignedMoneyToMinor(recBalanceInput);
  const recDiffMinor =
    parsedStatementMinor !== null ? parsedStatementMinor - recClearedBalanceMinor : null;

  const handleFinishReconcile = async () => {
    if (!recAccountId || parsedStatementMinor === null) {
      toast.error('Select an account and enter the bank statement ending balance');
      return;
    }
    setRecFinishing(true);
    try {
      const res = await api.reconcileAccount({
        account_id: recAccountId,
        statement_date: recDate,
        statement_balance_minor: parsedStatementMinor,
        transaction_ids: Array.from(recCheckedIds),
      });
      bumpRevision();
      toast.success(
        `Reconciled ${res.reconciled_count} entries (diff: ${formatMoney(
          res.difference_minor,
          recAccount?.currency
        )})`
      );
      if (res.difference_minor === 0) {
        setReconcileOpen(false);
      }
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'Reconciliation failed');
    } finally {
      setRecFinishing(false);
    }
  };

  const hasFilters = Boolean(
    search ||
      accountId ||
      categoryId ||
      typeFilter ||
      reconFilter ||
      reimbFilter ||
      tagFilter ||
      fromDate ||
      toDate
  );

  const clearFilters = () => {
    setSearchParams(new URLSearchParams(), { replace: true });
  };

  // Multi-select helpers
  const allVisibleSelected = Boolean(
    data && data.items.length > 0 && data.items.every((t) => selectedIds.has(t.id))
  );

  const toggleSelectAll = () => {
    if (!data) return;
    if (allVisibleSelected) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(data.items.map((t) => t.id)));
    }
  };

  const toggleSelectOne = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const runBulkAction = async (
    payload: Parameters<typeof api.bulkTransactions>[0],
    successMsg: string
  ) => {
    setBulkBusy(true);
    try {
      await api.bulkTransactions(payload);
      toast.success(successMsg);
      setSelectedIds(new Set());
      setBulkTagInput('');
      bumpRevision();
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'Bulk action failed');
    } finally {
      setBulkBusy(false);
    }
  };

  const handleQuickSettle = async (tx: TransactionDetail) => {
    try {
      await api.updateTransaction(tx.id, { reimbursement_status: 'settled' });
      toast.success(`Marked "${tx.merchant}" as settled`);
      bumpRevision();
    } catch {
      toast.error('Could not settle shared expense');
    }
  };

  const startInlineEdit = (tx: TransactionDetail) => {
    if (tx.splits.length > 0) {
      openAddTransaction({ editTransaction: tx });
      return;
    }
    setInlineDraft({
      id: tx.id,
      date: tx.date,
      merchant: tx.merchant,
      note: tx.note,
      account_id: tx.account_id,
      category_id: tx.category_id ?? '',
      amount: minorToInputString(tx.amount_minor),
      is_refund: tx.is_refund,
    });
  };

  const saveInlineEdit = async (tx: TransactionDetail) => {
    if (!inlineDraft) return;
    const minor = parsePositiveMoneyToMinor(inlineDraft.amount);
    if (!minor) {
      toast.error('Amount must be greater than 0');
      return;
    }
    if (!isValidDateString(inlineDraft.date)) {
      toast.error('Enter a valid calendar date');
      return;
    }

    setSavingInline(true);
    try {
      await api.updateTransaction(tx.id, {
        date: inlineDraft.date,
        merchant: inlineDraft.merchant.trim(),
        note: inlineDraft.note.trim(),
        account_id: tx.type === 'transfer' ? undefined : inlineDraft.account_id,
        category_id: tx.type === 'transfer' ? null : inlineDraft.category_id || null,
        amount_minor: minor,
        is_refund: tx.type === 'expense' ? inlineDraft.is_refund : false,
      });
      toast.success(
        tx.type === 'transfer' ? 'Updated both linked transfer legs' : 'Transaction updated'
      );
      setInlineDraft(null);
      bumpRevision();
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'Failed to update transaction');
    } finally {
      setSavingInline(false);
    }
  };

  const confirmDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      const res = await api.deleteTransaction(deleteTarget.id);
      toast.success(
        res.deleted_count > 1
          ? 'Deleted both linked transfer rows'
          : 'Transaction deleted'
      );
      setDeleteTarget(null);
      bumpRevision();
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'Failed to delete transaction');
    } finally {
      setDeleting(false);
    }
  };

  const handleExport = async (format: 'csv' | 'json') => {
    setExporting(true);
    try {
      const full = await api.getTransactions({
        search: search.trim() || undefined,
        accountId: accountId || undefined,
        categoryId: categoryId || undefined,
        type: typeFilter || undefined,
        reconciliationStatus: reconFilter || undefined,
        reimbursementStatus: reimbFilter || undefined,
        tag: tagFilter.trim() || undefined,
        from: fromDate || undefined,
        to: toDate || undefined,
        page: 1,
        pageSize: 1000,
      });
      if (format === 'csv') {
        exportTransactionsCsv(full.items, 'ledger-transactions.csv');
      } else {
        exportTransactionsJson(full.items, 'ledger-transactions.json');
      }
      toast.success(`Exported ${full.items.length} transactions as ${format.toUpperCase()}`);
    } catch {
      toast.error('Export failed');
    } finally {
      setExporting(false);
    }
  };

  const startIndex = data && data.total > 0 ? (data.page - 1) * data.pageSize + 1 : 0;
  const endIndex = data ? Math.min(data.page * data.pageSize, data.total) : 0;

  return (
    <div className="space-y-5 animate-fade-rise">
      {/* Page Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-[var(--text-primary)]">
            Transactions
          </h1>
          <p className="mt-0.5 text-sm text-[var(--text-secondary)]">
            Search, split, attach receipts, bulk edit, reconcile statements, and export
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setReconcileOpen((o) => !o)}
            className={`inline-flex h-9 items-center gap-1.5 rounded-lg border px-3 text-xs font-medium transition-colors ${
              reconcileOpen
                ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--text-primary)]'
                : 'border-[var(--border-strong)] bg-[var(--surface)] text-[var(--text-primary)] hover:bg-[var(--surface-hover)]'
            }`}
          >
            <Scale className="h-3.5 w-3.5 text-[var(--text-secondary)]" strokeWidth={1.6} />
            <span>Reconcile</span>
          </button>

          <button
            type="button"
            onClick={() => setRulesModalOpen(true)}
            className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-3 text-xs font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--surface-hover)]"
          >
            <Sparkles className="h-3.5 w-3.5 text-[var(--text-secondary)]" strokeWidth={1.6} />
            <span>Rules</span>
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
            disabled={exporting}
            onClick={() => handleExport('csv')}
            className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-3 text-xs font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--surface-hover)] disabled:opacity-50"
          >
            <Download className="h-3.5 w-3.5 text-[var(--text-secondary)]" strokeWidth={1.6} />
            <span>CSV</span>
          </button>

          <button
            type="button"
            disabled={exporting}
            onClick={() => handleExport('json')}
            className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-3 text-xs font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--surface-hover)] disabled:opacity-50"
          >
            <Download className="h-3.5 w-3.5 text-[var(--text-secondary)]" strokeWidth={1.6} />
            <span>JSON</span>
          </button>

          <button
            type="button"
            onClick={() => openAddTransaction()}
            className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[var(--btn-primary-bg)] px-3.5 text-sm font-medium text-[var(--btn-primary-text)] transition-colors hover:bg-[var(--btn-primary-hover)]"
          >
            <Plus className="h-4 w-4" strokeWidth={1.75} />
            <span>Add transaction</span>
          </button>
        </div>
      </div>

      {/* Reconciliation Mode Panel */}
      {reconcileOpen && (
        <section className="rounded-xl border border-[var(--border-strong)] bg-[var(--surface)] p-5 shadow-[var(--shadow-sm)] space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold text-[var(--text-primary)]">
                Statement reconciliation mode
              </h2>
              <p className="text-xs text-[var(--text-muted)]">
                Match cleared entries against your bank statement ending balance to catch missing or
                duplicate entries
              </p>
            </div>
            <button
              type="button"
              onClick={() => setReconcileOpen(false)}
              className="rounded-md p-1.5 text-[var(--text-muted)] hover:bg-[var(--surface-hover)]"
              aria-label="Close reconciliation panel"
            >
              <X className="h-4 w-4" strokeWidth={1.6} />
            </button>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div>
              <label className="block text-[11px] font-medium text-[var(--text-secondary)] mb-1">
                Account
              </label>
              <select
                value={recAccountId}
                onChange={(e) => setRecAccountId(e.target.value)}
                className="h-9 w-full rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-2.5 text-xs"
              >
                {accounts.map((acc) => (
                  <option key={acc.id} value={acc.id}>
                    {acc.name} ({acc.currency})
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-[11px] font-medium text-[var(--text-secondary)] mb-1">
                Statement date
              </label>
              <input
                type="date"
                value={recDate}
                onChange={(e) => setRecDate(e.target.value)}
                className="font-mono-num h-9 w-full rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-2.5 text-xs"
              />
            </div>
            <div>
              <label className="block text-[11px] font-medium text-[var(--text-secondary)] mb-1">
                Statement ending balance ({recAccount?.currency ?? ''})
              </label>
              <input
                type="text"
                inputMode="decimal"
                placeholder="e.g. 45200.00"
                value={recBalanceInput}
                onChange={(e) => setRecBalanceInput(e.target.value)}
                className="font-mono-num h-9 w-full rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-2.5 text-xs"
              />
            </div>
          </div>

          {/* Live Reconciliation Math Strip */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3 rounded-lg border border-[var(--border)] bg-[var(--surface-subtle)] p-3 text-xs">
            <div>
              <span className="text-[var(--text-muted)]">Cleared balance</span>
              <p className="font-mono-num mt-0.5 text-sm font-semibold text-[var(--text-primary)]">
                {formatMoney(recClearedBalanceMinor, recAccount?.currency)}
              </p>
            </div>
            <div>
              <span className="text-[var(--text-muted)]">Statement balance</span>
              <p className="font-mono-num mt-0.5 text-sm font-semibold text-[var(--text-primary)]">
                {parsedStatementMinor !== null
                  ? formatMoney(parsedStatementMinor, recAccount?.currency)
                  : 'Enter ending balance'}
              </p>
            </div>
            <div>
              <span className="text-[var(--text-muted)]">Difference</span>
              <p
                className={`font-mono-num mt-0.5 text-sm font-semibold ${
                  recDiffMinor === 0
                    ? 'text-[var(--positive)]'
                    : recDiffMinor !== null
                      ? 'text-[var(--danger)]'
                      : 'text-[var(--text-muted)]'
                }`}
              >
                {recDiffMinor !== null
                  ? formatMoney(recDiffMinor, recAccount?.currency, { showPlus: true })
                  : '—'}
              </p>
            </div>
          </div>

          {/* Checklist of account entries up to statement date */}
          <div className="max-h-56 overflow-y-auto divide-y divide-[var(--border)] rounded-lg border border-[var(--border)]">
            {recLoading ? (
              <p className="p-4 text-center text-xs text-[var(--text-muted)]">
                Loading account entries...
              </p>
            ) : recEntries.length === 0 ? (
              <p className="p-4 text-center text-xs text-[var(--text-muted)]">
                No entries in this account on or before {formatDate(recDate)}
              </p>
            ) : (
              recEntries.map((tx) => {
                const checked = recCheckedIds.has(tx.id);
                const isCredit =
                  tx.type === 'income' ||
                  (tx.type === 'expense' && tx.is_refund) ||
                  (tx.type === 'transfer' && tx.transfer_direction === 'in');
                return (
                  <label
                    key={tx.id}
                    className="flex cursor-pointer items-center justify-between gap-3 px-3.5 py-2 text-xs hover:bg-[var(--surface-hover)]"
                  >
                    <span className="flex items-center gap-2.5 min-w-0">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => {
                          setRecCheckedIds((prev) => {
                            const next = new Set(prev);
                            if (next.has(tx.id)) next.delete(tx.id);
                            else next.add(tx.id);
                            return next;
                          });
                        }}
                        className="h-3.5 w-3.5 rounded accent-[var(--accent)]"
                      />
                      <span className="font-mono-num text-[var(--text-muted)] shrink-0">
                        {formatDate(tx.date)}
                      </span>
                      <span className="truncate font-medium text-[var(--text-primary)]">
                        {tx.merchant}
                      </span>
                      {tx.reconciliation_status === 'reconciled' && (
                        <span className="rounded bg-[var(--positive-bg)] px-1.5 py-0.5 text-[10px] text-[var(--positive)]">
                          Reconciled
                        </span>
                      )}
                    </span>
                    <span
                      className={`font-mono-num font-medium shrink-0 ${
                        isCredit ? 'text-[var(--positive)]' : 'text-[var(--text-primary)]'
                      }`}
                    >
                      {formatMoney(isCredit ? tx.amount_minor : -tx.amount_minor, tx.account_currency, {
                        showPlus: true,
                      })}
                    </span>
                  </label>
                );
              })
            )}
          </div>

          <div className="flex items-center justify-between gap-2">
            <span className="text-xs text-[var(--text-muted)]">
              {recCheckedIds.size} of {recEntries.length} entries checked
            </span>
            <button
              type="button"
              disabled={recFinishing || parsedStatementMinor === null}
              onClick={() => void handleFinishReconcile()}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-[var(--btn-primary-bg)] px-3.5 text-xs font-medium text-[var(--btn-primary-text)] hover:bg-[var(--btn-primary-hover)] disabled:opacity-45"
            >
              <CheckCircle2 className="h-3.5 w-3.5" strokeWidth={1.75} />
              <span>{recFinishing ? 'Locking...' : 'Finish reconciliation'}</span>
            </button>
          </div>
        </section>
      )}

      {/* Filters Card */}
      <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 shadow-[var(--shadow-sm)] space-y-3">
        <div className="grid grid-cols-1 gap-3 md:grid-cols-12">
          <div className="md:col-span-4 relative">
            <Search
              className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--text-muted)]"
              strokeWidth={1.6}
            />
            <input
              type="text"
              placeholder="Search merchant, note, or tag"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                updateUrlParam('search', e.target.value);
              }}
              className="h-9 w-full rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] pl-9 pr-3 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)]"
            />
          </div>

          <select
            value={accountId}
            onChange={(e) => updateUrlParam('accountId', e.target.value)}
            aria-label="Filter by account"
            className="md:col-span-2 h-9 rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-2.5 text-xs text-[var(--text-primary)]"
          >
            <option value="">All accounts</option>
            {accounts.map((acc) => (
              <option key={acc.id} value={acc.id}>
                {acc.name}
              </option>
            ))}
          </select>

          <select
            value={categoryId}
            onChange={(e) => updateUrlParam('categoryId', e.target.value)}
            aria-label="Filter by category"
            className="md:col-span-2 h-9 rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-2.5 text-xs text-[var(--text-primary)]"
          >
            <option value="">All categories</option>
            <option value="uncategorized">Uncategorized</option>
            {categories.map((cat) => (
              <option key={cat.id} value={cat.id}>
                {cat.name}
              </option>
            ))}
          </select>

          <select
            value={typeFilter}
            onChange={(e) => updateUrlParam('type', e.target.value)}
            aria-label="Filter by type"
            className="md:col-span-2 h-9 rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-2.5 text-xs text-[var(--text-primary)]"
          >
            <option value="">All types</option>
            <option value="expense">Expense</option>
            <option value="income">Income</option>
            <option value="transfer">Transfer</option>
          </select>

          <div className="md:col-span-2 flex items-center justify-end">
            {hasFilters ? (
              <button
                type="button"
                onClick={clearFilters}
                className="inline-flex h-9 w-full items-center justify-center gap-1.5 rounded-lg border border-[var(--border-strong)] px-3 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
              >
                <X className="h-3.5 w-3.5" strokeWidth={1.6} />
                <span>Clear filters</span>
              </button>
            ) : (
              <span className="inline-flex items-center gap-1.5 text-xs text-[var(--text-muted)]">
                <SlidersHorizontal className="h-3.5 w-3.5" strokeWidth={1.6} />
                <span>More filters below</span>
              </span>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 pt-2 border-t border-[var(--border)]">
          <div className="flex items-center gap-1.5">
            <label className="text-xs text-[var(--text-muted)]">From</label>
            <input
              type="date"
              value={fromDate}
              onChange={(e) => updateUrlParam('from', e.target.value)}
              className="font-mono-num h-8 rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-2 text-xs text-[var(--text-primary)]"
            />
          </div>
          <div className="flex items-center gap-1.5">
            <label className="text-xs text-[var(--text-muted)]">To</label>
            <input
              type="date"
              value={toDate}
              onChange={(e) => updateUrlParam('to', e.target.value)}
              className="font-mono-num h-8 rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-2 text-xs text-[var(--text-primary)]"
            />
          </div>

          <select
            value={reconFilter}
            onChange={(e) => updateUrlParam('reconciliationStatus', e.target.value)}
            aria-label="Filter by reconciliation status"
            className="h-8 rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-2 text-xs text-[var(--text-primary)]"
          >
            <option value="">Any status</option>
            <option value="uncleared">Uncleared</option>
            <option value="cleared">Cleared</option>
            <option value="reconciled">Reconciled</option>
          </select>

          <select
            value={reimbFilter}
            onChange={(e) => updateUrlParam('reimbursementStatus', e.target.value)}
            aria-label="Filter by shared expense status"
            className="h-8 rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-2 text-xs text-[var(--text-primary)]"
          >
            <option value="">All personal/shared</option>
            <option value="owed">Owed to me</option>
            <option value="settled">Settled</option>
          </select>

          <input
            type="text"
            placeholder="#Tag filter"
            value={tagFilter}
            onChange={(e) => {
              setTagFilter(e.target.value);
              updateUrlParam('tag', e.target.value.replace(/^#/, ''));
            }}
            className="h-8 w-28 rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-2.5 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)]"
          />

          {data && (
            <span className="ml-auto font-mono-num text-xs text-[var(--text-muted)]">
              {data.total} {data.total === 1 ? 'entry' : 'entries'}
            </span>
          )}
        </div>
      </div>

      {/* Multi-Select Bulk Actions Bar */}
      {selectedIds.size > 0 && (
        <div className="flex flex-wrap items-center gap-2.5 rounded-xl border border-[var(--accent)]/45 bg-[var(--surface)] px-4 py-3 shadow-[var(--shadow-sm)] text-xs">
          <span className="font-mono-num font-semibold text-[var(--text-primary)]">
            {selectedIds.size} selected
          </span>
          <button
            type="button"
            onClick={() => setSelectedIds(new Set())}
            className="text-[var(--text-muted)] hover:text-[var(--text-primary)] underline"
          >
            Clear
          </button>

          <div className="h-4 w-px bg-[var(--border)] mx-1 hidden sm:block" />

          {/* Bulk Categorize */}
          <div className="inline-flex items-center gap-1">
            <select
              value={bulkCategoryId}
              onChange={(e) => setBulkCategoryId(e.target.value)}
              className="h-7 rounded-md border border-[var(--border-strong)] bg-[var(--surface)] px-2 text-xs"
            >
              <option value="">Uncategorized</option>
              {categories.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name} ({c.type})
                </option>
              ))}
            </select>
            <button
              type="button"
              disabled={bulkBusy}
              onClick={() =>
                void runBulkAction(
                  {
                    ids: Array.from(selectedIds),
                    action: 'categorize',
                    category_id: bulkCategoryId || null,
                  },
                  'Updated category for selected rows'
                )
              }
              className="h-7 rounded-md border border-[var(--border-strong)] bg-[var(--surface-subtle)] px-2.5 font-medium text-[var(--text-primary)] hover:bg-[var(--surface-hover)] disabled:opacity-45"
            >
              Assign
            </button>
          </div>

          {/* Bulk Add Tag */}
          <div className="inline-flex items-center gap-1">
            <input
              type="text"
              placeholder="Add tag..."
              value={bulkTagInput}
              onChange={(e) => setBulkTagInput(e.target.value)}
              className="h-7 w-24 rounded-md border border-[var(--border-strong)] bg-[var(--surface)] px-2 text-xs"
            />
            <button
              type="button"
              disabled={bulkBusy || !bulkTagInput.trim()}
              onClick={() =>
                void runBulkAction(
                  {
                    ids: Array.from(selectedIds),
                    action: 'add_tag',
                    tag: bulkTagInput.trim().replace(/^#/, ''),
                  },
                  `Added tag #${bulkTagInput.trim().replace(/^#/, '')}`
                )
              }
              className="h-7 rounded-md border border-[var(--border-strong)] bg-[var(--surface-subtle)] px-2 font-medium text-[var(--text-primary)] hover:bg-[var(--surface-hover)] disabled:opacity-45"
            >
              + Tag
            </button>
          </div>

          {/* Bulk Cleared / Settled / Delete */}
          <button
            type="button"
            disabled={bulkBusy}
            onClick={() =>
              void runBulkAction(
                {
                  ids: Array.from(selectedIds),
                  action: 'set_status',
                  reconciliation_status: 'cleared',
                },
                'Marked selected rows as cleared'
              )
            }
            className="h-7 rounded-md border border-[var(--border-strong)] px-2.5 font-medium text-[var(--text-primary)] hover:bg-[var(--surface-hover)] disabled:opacity-45"
          >
            Mark cleared
          </button>

          <button
            type="button"
            disabled={bulkBusy}
            onClick={() =>
              void runBulkAction(
                {
                  ids: Array.from(selectedIds),
                  action: 'set_reimbursement',
                  reimbursement_status: 'settled',
                },
                'Marked selected rows as settled'
              )
            }
            className="h-7 rounded-md border border-[var(--border-strong)] px-2.5 font-medium text-[var(--text-primary)] hover:bg-[var(--surface-hover)] disabled:opacity-45"
          >
            Mark settled
          </button>

          <button
            type="button"
            disabled={bulkBusy}
            onClick={() =>
              void runBulkAction(
                {
                  ids: Array.from(selectedIds),
                  action: 'delete',
                },
                `Deleted ${selectedIds.size} selected transactions`
              )
            }
            className="ml-auto inline-flex h-7 items-center gap-1 rounded-md bg-[var(--danger)] px-2.5 font-medium text-white disabled:opacity-45"
          >
            <Trash2 className="h-3 w-3" strokeWidth={1.6} />
            <span>Delete</span>
          </button>
        </div>
      )}

      {/* Table */}
      {loading && !data ? (
        <TableSkeleton rows={8} />
      ) : data && data.items.length > 0 ? (
        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] shadow-[var(--shadow-sm)] overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[860px] text-left text-sm border-collapse">
              <thead>
                <tr className="border-b border-[var(--border)] bg-[var(--surface-subtle)] text-xs font-medium text-[var(--text-secondary)]">
                  <th className="pl-4 pr-2 py-3 w-9">
                    <input
                      type="checkbox"
                      checked={allVisibleSelected}
                      onChange={toggleSelectAll}
                      aria-label="Select all visible rows"
                      className="h-3.5 w-3.5 rounded accent-[var(--accent)]"
                    />
                  </th>
                  <th className="px-3 py-3 w-[124px]">Date</th>
                  <th className="px-3 py-3">Merchant & tags</th>
                  <th className="px-3 py-3 w-[170px]">Category</th>
                  <th className="px-3 py-3 w-[155px]">Account</th>
                  <th className="px-3 py-3 w-[132px] text-right">Amount</th>
                  <th className="px-4 py-3 w-[126px] text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border)]">
                {data.items.map((tx) => {
                  const isEditingRow = inlineDraft?.id === tx.id;
                  const isSelected = selectedIds.has(tx.id);
                  const isCredit =
                    tx.type === 'income' ||
                    (tx.type === 'expense' && tx.is_refund) ||
                    (tx.type === 'transfer' && tx.transfer_direction === 'in');
                  const signedMinor = isCredit ? tx.amount_minor : -tx.amount_minor;
                  const amountTone =
                    tx.type === 'transfer'
                      ? 'text-[var(--transfer)]'
                      : isCredit
                        ? 'text-[var(--positive)]'
                        : 'text-[var(--text-primary)]';

                  if (isEditingRow && inlineDraft) {
                    const validCats = categories.filter((c) => c.type === tx.type);
                    return (
                      <tr key={tx.id} className="bg-[var(--surface-subtle)]/75">
                        <td className="pl-4 pr-2 py-2.5 align-top" />
                        <td className="px-3 py-2.5 align-top">
                          <input
                            type="date"
                            value={inlineDraft.date}
                            onChange={(e) =>
                              setInlineDraft({ ...inlineDraft, date: e.target.value })
                            }
                            className="font-mono-num h-8 w-full rounded-md border border-[var(--border-strong)] bg-[var(--surface)] px-2 text-xs"
                          />
                        </td>
                        <td className="px-3 py-2.5 align-top space-y-1.5">
                          <input
                            type="text"
                            value={inlineDraft.merchant}
                            onChange={(e) =>
                              setInlineDraft({ ...inlineDraft, merchant: e.target.value })
                            }
                            placeholder="Merchant"
                            className="h-8 w-full rounded-md border border-[var(--border-strong)] bg-[var(--surface)] px-2 text-xs"
                          />
                          <input
                            type="text"
                            value={inlineDraft.note}
                            onChange={(e) =>
                              setInlineDraft({ ...inlineDraft, note: e.target.value })
                            }
                            placeholder="Note"
                            className="h-7 w-full rounded-md border border-[var(--border)] bg-[var(--surface)] px-2 text-xs text-[var(--text-secondary)]"
                          />
                        </td>
                        <td className="px-3 py-2.5 align-top">
                          {tx.type === 'transfer' ? (
                            <span className="inline-flex h-8 items-center text-xs text-[var(--text-muted)]">
                              Transfer
                            </span>
                          ) : (
                            <select
                              value={inlineDraft.category_id}
                              onChange={(e) =>
                                setInlineDraft({
                                  ...inlineDraft,
                                  category_id: e.target.value,
                                })
                              }
                              className="h-8 w-full rounded-md border border-[var(--border-strong)] bg-[var(--surface)] px-2 text-xs"
                            >
                              <option value="">Uncategorized</option>
                              {validCats.map((c) => (
                                <option key={c.id} value={c.id}>
                                  {c.name}
                                </option>
                              ))}
                            </select>
                          )}
                        </td>
                        <td className="px-3 py-2.5 align-top">
                          {tx.type === 'transfer' ? (
                            <span className="inline-flex h-8 items-center text-xs text-[var(--text-secondary)]">
                              {tx.account_name}
                            </span>
                          ) : (
                            <select
                              value={inlineDraft.account_id}
                              onChange={(e) =>
                                setInlineDraft({
                                  ...inlineDraft,
                                  account_id: e.target.value,
                                })
                              }
                              className="h-8 w-full rounded-md border border-[var(--border-strong)] bg-[var(--surface)] px-2 text-xs"
                            >
                              {accounts.map((a) => (
                                <option key={a.id} value={a.id}>
                                  {a.name}
                                </option>
                              ))}
                            </select>
                          )}
                        </td>
                        <td className="px-3 py-2.5 align-top space-y-1.5">
                          <input
                            type="text"
                            inputMode="decimal"
                            value={inlineDraft.amount}
                            onChange={(e) =>
                              setInlineDraft({ ...inlineDraft, amount: e.target.value })
                            }
                            className="font-mono-num h-8 w-full rounded-md border border-[var(--border-strong)] bg-[var(--surface)] px-2 text-right text-xs"
                          />
                          {tx.type === 'expense' && (
                            <label className="flex items-center justify-end gap-1.5 text-[11px] text-[var(--text-secondary)]">
                              <input
                                type="checkbox"
                                checked={inlineDraft.is_refund}
                                onChange={(e) =>
                                  setInlineDraft({
                                    ...inlineDraft,
                                    is_refund: e.target.checked,
                                  })
                                }
                              />
                              <span>Refund</span>
                            </label>
                          )}
                        </td>
                        <td className="px-4 py-2.5 align-top text-right">
                          <div className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              disabled={savingInline}
                              onClick={() => saveInlineEdit(tx)}
                              className="flex h-8 w-8 items-center justify-center rounded-md bg-[var(--btn-primary-bg)] text-[var(--btn-primary-text)] hover:bg-[var(--btn-primary-hover)] disabled:opacity-50"
                              aria-label="Save inline changes"
                            >
                              <Check className="h-4 w-4" strokeWidth={1.75} />
                            </button>
                            <button
                              type="button"
                              onClick={() => setInlineDraft(null)}
                              className="flex h-8 w-8 items-center justify-center rounded-md border border-[var(--border-strong)] bg-[var(--surface)] text-[var(--text-secondary)] hover:bg-[var(--surface-hover)]"
                              aria-label="Cancel inline edit"
                            >
                              <X className="h-4 w-4" strokeWidth={1.75} />
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  }

                  return (
                    <tr
                      key={tx.id}
                      className={`transition-colors hover:bg-[var(--surface-hover)]/65 ${
                        isSelected ? 'bg-[var(--accent-soft)]/50' : ''
                      }`}
                    >
                      <td className="pl-4 pr-2 py-3">
                        <input
                          type="checkbox"
                          checked={isSelected}
                          onChange={() => toggleSelectOne(tx.id)}
                          aria-label={`Select ${tx.merchant}`}
                          className="h-3.5 w-3.5 rounded accent-[var(--accent)]"
                        />
                      </td>
                      <td className="px-3 py-3 font-mono-num text-xs text-[var(--text-secondary)] whitespace-nowrap">
                        <div className="flex items-center gap-1.5">
                          <span>{formatDate(tx.date)}</span>
                          {tx.reconciliation_status === 'reconciled' && (
                            <span
                              title="Reconciled"
                              className="text-[var(--positive)]"
                            >
                              <CheckCircle2 className="h-3 w-3" strokeWidth={1.75} />
                            </span>
                          )}
                          {tx.reconciliation_status === 'cleared' && (
                            <span
                              title="Cleared"
                              className="h-1.5 w-1.5 rounded-full bg-[var(--positive)]"
                            />
                          )}
                        </div>
                      </td>
                      <td className="px-3 py-3">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span
                            onClick={() => openAddTransaction({ editTransaction: tx })}
                            className="cursor-pointer font-medium text-[var(--text-primary)] hover:underline truncate max-w-[240px]"
                          >
                            {tx.merchant}
                          </span>
                          {tx.is_refund && (
                            <span className="rounded bg-[var(--positive-bg)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--positive)]">
                              Refund
                            </span>
                          )}
                          {tx.reimbursement_status === 'owed' && (
                            <span className="inline-flex items-center gap-1 rounded bg-[var(--warning-bg)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--warning)]">
                              <span>
                                Owed {formatMoney(tx.reimbursable_minor, tx.account_currency)}
                                {tx.reimbursement_counterparty
                                  ? ` (${tx.reimbursement_counterparty})`
                                  : ''}
                              </span>
                              <button
                                type="button"
                                onClick={() => void handleQuickSettle(tx)}
                                className="underline ml-0.5"
                                title="Mark as settled"
                              >
                                Settle
                              </button>
                            </span>
                          )}
                          {tx.reimbursement_status === 'settled' && (
                            <span className="rounded bg-[var(--positive-bg)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--positive)]">
                              Settled
                            </span>
                          )}
                          {tx.import_batch_id && (
                            <span className="rounded bg-[var(--surface-subtle)] border border-[var(--border)] px-1.5 py-0.5 text-[10px] text-[var(--text-muted)]">
                              CSV
                            </span>
                          )}
                        </div>
                        {(tx.note || tx.tags.length > 0) && (
                          <div className="mt-0.5 flex flex-wrap items-center gap-1.5">
                            {tx.tags.map((tg) => (
                              <button
                                key={tg}
                                type="button"
                                onClick={() => updateUrlParam('tag', tg)}
                                className="rounded bg-[var(--surface-subtle)] border border-[var(--border)] px-1.5 py-0.25 text-[10px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                              >
                                #{tg}
                              </button>
                            ))}
                            {tx.note && (
                              <span className="truncate max-w-[260px] text-xs text-[var(--text-muted)]">
                                {tx.note}
                              </span>
                            )}
                          </div>
                        )}
                      </td>
                      <td className="px-3 py-3">
                        {tx.type === 'transfer' ? (
                          <span className="inline-flex items-center gap-1.5 rounded-md bg-[var(--transfer-bg)] px-2 py-0.5 text-xs font-medium text-[var(--transfer)]">
                            <CategoryIcon name="repeat" className="h-3 w-3" />
                            <span>
                              {tx.transfer_direction === 'out' ? 'Transfer out' : 'Transfer in'}
                            </span>
                          </span>
                        ) : tx.splits.length > 0 ? (
                          <div className="space-y-0.5">
                            <span className="inline-flex items-center gap-1 rounded bg-[var(--surface-subtle)] border border-[var(--border)] px-1.5 py-0.5 text-[11px] font-medium text-[var(--text-primary)]">
                              <Split className="h-3 w-3 text-[var(--text-secondary)]" strokeWidth={1.6} />
                              <span>Split ({tx.splits.length})</span>
                            </span>
                            <p className="truncate max-w-[160px] text-[10px] text-[var(--text-muted)]">
                              {tx.splits.map((s) => s.category_name ?? 'Uncat').join(', ')}
                            </p>
                          </div>
                        ) : tx.category_name ? (
                          <span className="inline-flex items-center gap-2 text-xs text-[var(--text-primary)]">
                            <span
                              className="h-2 w-2 rounded-full shrink-0"
                              style={{ backgroundColor: tx.category_color ?? '#71717a' }}
                            />
                            <span className="truncate">{tx.category_name}</span>
                          </span>
                        ) : (
                          <span className="text-xs text-[var(--text-muted)]">Uncategorized</span>
                        )}
                      </td>
                      <td className="px-3 py-3">
                        <p className="text-xs font-medium text-[var(--text-primary)] truncate">
                          {tx.account_name}
                        </p>
                        {tx.type === 'transfer' && tx.counterpart_account_name && (
                          <p className="text-[11px] text-[var(--text-muted)] truncate">
                            {tx.transfer_direction === 'out'
                              ? `→ ${tx.counterpart_account_name}`
                              : `← ${tx.counterpart_account_name}`}
                          </p>
                        )}
                      </td>
                      <td
                        className={`px-3 py-3 font-mono-num text-right text-sm font-medium whitespace-nowrap ${amountTone}`}
                      >
                        {formatMoney(signedMinor, tx.account_currency, { showPlus: true })}
                      </td>
                      <td className="px-4 py-3 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => setReceiptTarget(tx)}
                            className={`relative rounded-md p-1.5 transition-colors hover:bg-[var(--surface-hover)] ${
                              tx.receipt_count > 0
                                ? 'text-[var(--text-primary)]'
                                : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                            }`}
                            title={
                              tx.receipt_count > 0
                                ? `${tx.receipt_count} receipt(s) attached`
                                : 'Attach receipt'
                            }
                            aria-label={`Receipts for ${tx.merchant}`}
                          >
                            <Paperclip className="h-3.5 w-3.5" strokeWidth={1.6} />
                            {tx.receipt_count > 0 && (
                              <span className="font-mono-num absolute -right-0.5 -top-0.5 flex h-3.5 min-w-[14px] items-center justify-center rounded-full bg-[var(--btn-primary-bg)] px-0.5 text-[9px] font-medium text-[var(--btn-primary-text)]">
                                {tx.receipt_count}
                              </span>
                            )}
                          </button>
                          <button
                            type="button"
                            onClick={() => startInlineEdit(tx)}
                            className="rounded-md p-1.5 text-[var(--text-muted)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
                            title={tx.splits.length > 0 ? 'Edit split transaction' : 'Inline edit'}
                            aria-label={`Edit ${tx.merchant}`}
                          >
                            <Pencil className="h-3.5 w-3.5" strokeWidth={1.6} />
                          </button>
                          <button
                            type="button"
                            onClick={() => setDeleteTarget(tx)}
                            className="rounded-md p-1.5 text-[var(--text-muted)] transition-colors hover:bg-[var(--danger-bg)] hover:text-[var(--danger)]"
                            title="Delete transaction"
                            aria-label={`Delete ${tx.merchant}`}
                          >
                            <Trash2 className="h-3.5 w-3.5" strokeWidth={1.6} />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {/* Pagination */}
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--border)] px-4 py-3 text-xs text-[var(--text-secondary)]">
            <span className="font-mono-num">
              Showing {startIndex}–{endIndex} of {data.total}
            </span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={data.page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="inline-flex h-8 items-center gap-1 rounded-lg border border-[var(--border-strong)] px-2.5 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--surface-hover)] disabled:opacity-40"
              >
                <ChevronLeft className="h-3.5 w-3.5" strokeWidth={1.6} />
                <span>Previous</span>
              </button>
              <span className="font-mono-num px-2 text-[var(--text-muted)]">
                Page {data.page} / {data.totalPages}
              </span>
              <button
                type="button"
                disabled={data.page >= data.totalPages}
                onClick={() => setPage((p) => Math.min(data.totalPages, p + 1))}
                className="inline-flex h-8 items-center gap-1 rounded-lg border border-[var(--border-strong)] px-2.5 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--surface-hover)] disabled:opacity-40"
              >
                <span>Next</span>
                <ChevronRight className="h-3.5 w-3.5" strokeWidth={1.6} />
              </button>
            </div>
          </div>
        </div>
      ) : (
        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)]">
          <EmptyState
            icon={Receipt}
            title={hasFilters ? 'No matching transactions' : 'No transactions yet'}
            description={
              hasFilters
                ? 'Adjust or clear your active filters to see more ledger entries.'
                : 'Add your first income, expense, or transfer, or import a bank CSV.'
            }
            action={
              hasFilters ? (
                <button
                  type="button"
                  onClick={clearFilters}
                  className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-[var(--border-strong)] px-4 text-sm font-medium text-[var(--text-primary)]"
                >
                  Clear filters
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => openAddTransaction()}
                  className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[var(--btn-primary-bg)] px-4 text-sm font-medium text-[var(--btn-primary-text)]"
                >
                  <Plus className="h-4 w-4" strokeWidth={1.75} />
                  <span>Add transaction</span>
                </button>
              )
            }
          />
        </div>
      )}

      {/* Delete confirmation modal */}
      <Modal
        open={Boolean(deleteTarget)}
        onClose={() => setDeleteTarget(null)}
        title="Delete transaction"
        maxWidthClass="max-w-md"
      >
        {deleteTarget && (
          <div className="space-y-4">
            <p className="text-sm text-[var(--text-secondary)]">
              Are you sure you want to delete{' '}
              <strong className="font-medium text-[var(--text-primary)]">
                {deleteTarget.merchant}
              </strong>{' '}
              for{' '}
              <span className="font-mono-num font-medium text-[var(--text-primary)]">
                {formatMoney(deleteTarget.amount_minor, deleteTarget.account_currency)}
              </span>
              ?
            </p>
            {deleteTarget.type === 'transfer' && (
              <p className="rounded-lg border border-[var(--warning)]/35 bg-[var(--warning-bg)] px-3 py-2 text-xs text-[var(--warning)]">
                This is a linked transfer. Deleting this leg will atomically remove both the
                debit and credit rows
                {deleteTarget.counterpart_account_name
                  ? ` (${deleteTarget.account_name} and ${deleteTarget.counterpart_account_name})`
                  : ''}
                .
              </p>
            )}
            <div className="flex justify-end gap-2 pt-2 border-t border-[var(--border)]">
              <button
                type="button"
                onClick={() => setDeleteTarget(null)}
                className="h-9 rounded-lg border border-[var(--border-strong)] px-4 text-sm font-medium text-[var(--text-secondary)]"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={deleting}
                onClick={confirmDelete}
                className="h-9 rounded-lg bg-[var(--danger)] px-4 text-sm font-medium text-white disabled:opacity-50"
              >
                {deleting ? 'Deleting...' : 'Delete'}
              </button>
            </div>
          </div>
        )}
      </Modal>

      <CategoryManagerModal open={catModalOpen} onClose={() => setCatModalOpen(false)} />
      <RulesManagerModal open={rulesModalOpen} onClose={() => setRulesModalOpen(false)} />
      <ReceiptsModal transaction={receiptTarget} onClose={() => setReceiptTarget(null)} />
    </div>
  );
}
