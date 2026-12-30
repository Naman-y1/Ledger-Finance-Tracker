import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Download,
  Pencil,
  Plus,
  Receipt,
  Search,
  SlidersHorizontal,
  Tags,
  Trash2,
  X,
} from 'lucide-react';
import type {
  PaginatedTransactions,
  TransactionDetail,
  TransactionType,
} from '@shared/types';
import { formatDisplayDate, isValidDateString } from '@shared/dates';
import {
  formatMinor,
  minorToInputString,
  parsePositiveMoneyToMinor,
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
  const { accounts, categories, revision, bumpRevision, openAddTransaction } = useLedger();
  const toast = useToast();

  const [search, setSearch] = useState(searchParams.get('search') ?? '');
  const [accountId, setAccountId] = useState(searchParams.get('accountId') ?? '');
  const [categoryId, setCategoryId] = useState(searchParams.get('categoryId') ?? '');
  const [typeFilter, setTypeFilter] = useState<TransactionType | ''>(
    (searchParams.get('type') as TransactionType | null) ?? ''
  );
  const [fromDate, setFromDate] = useState(searchParams.get('from') ?? '');
  const [toDate, setToDate] = useState(searchParams.get('to') ?? '');
  const [page, setPage] = useState(1);
  const pageSize = 20;

  const [data, setData] = useState<PaginatedTransactions | null>(null);
  const [loading, setLoading] = useState(true);
  const [exporting, setExporting] = useState(false);

  const [inlineDraft, setInlineDraft] = useState<InlineDraft | null>(null);
  const [savingInline, setSavingInline] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<TransactionDetail | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [catModalOpen, setCatModalOpen] = useState(false);

  // Sync URL query params back into local state when navigated from Dashboard/Accounts/Reports
  useEffect(() => {
    setSearch(searchParams.get('search') ?? '');
    setAccountId(searchParams.get('accountId') ?? '');
    setCategoryId(searchParams.get('categoryId') ?? '');
    setTypeFilter((searchParams.get('type') as TransactionType | null) ?? '');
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
          from: fromDate || undefined,
          to: toDate || undefined,
          page,
          pageSize,
        })
        .then((res) => {
          if (active) setData(res);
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
  }, [search, accountId, categoryId, typeFilter, fromDate, toDate, page, revision]);

  const hasFilters = Boolean(
    search || accountId || categoryId || typeFilter || fromDate || toDate
  );

  const clearFilters = () => {
    setSearchParams(new URLSearchParams(), { replace: true });
  };

  const startInlineEdit = (tx: TransactionDetail) => {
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
    <div className="space-y-6 animate-fade-rise">
      {/* Page Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-[var(--text-primary)]">
            Transactions
          </h1>
          <p className="mt-0.5 text-sm text-[var(--text-secondary)]">
            Search, filter, inline edit, and export ledger entries
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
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
              placeholder="Search merchant or note"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                updateUrlParam('search', e.target.value);
              }}
              className="h-9 w-full rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] pl-9 pr-3 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
            />
          </div>

          <select
            value={accountId}
            onChange={(e) => updateUrlParam('accountId', e.target.value)}
            aria-label="Filter by account"
            className="md:col-span-2 h-9 rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-2.5 text-sm text-[var(--text-primary)]"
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
            className="md:col-span-2 h-9 rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-2.5 text-sm text-[var(--text-primary)]"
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
            className="md:col-span-2 h-9 rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-2.5 text-sm text-[var(--text-primary)]"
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
                <span>Date range below</span>
              </span>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3 pt-1 border-t border-[var(--border)]">
          <div className="flex items-center gap-2">
            <label className="text-xs text-[var(--text-muted)]">From</label>
            <input
              type="date"
              value={fromDate}
              onChange={(e) => updateUrlParam('from', e.target.value)}
              className="font-mono-num h-8 rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-2.5 text-xs text-[var(--text-primary)]"
            />
          </div>
          <div className="flex items-center gap-2">
            <label className="text-xs text-[var(--text-muted)]">To</label>
            <input
              type="date"
              value={toDate}
              onChange={(e) => updateUrlParam('to', e.target.value)}
              className="font-mono-num h-8 rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-2.5 text-xs text-[var(--text-primary)]"
            />
          </div>
          {data && (
            <span className="ml-auto font-mono-num text-xs text-[var(--text-muted)]">
              {data.total} {data.total === 1 ? 'entry' : 'entries'}
            </span>
          )}
        </div>
      </div>

      {/* Table */}
      {loading && !data ? (
        <TableSkeleton rows={8} />
      ) : data && data.items.length > 0 ? (
        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] shadow-[var(--shadow-sm)] overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[760px] text-left text-sm border-collapse">
              <thead>
                <tr className="border-b border-[var(--border)] bg-[var(--surface-subtle)] text-xs font-medium text-[var(--text-secondary)]">
                  <th className="px-4 py-3 w-[124px]">Date</th>
                  <th className="px-4 py-3">Merchant</th>
                  <th className="px-4 py-3 w-[170px]">Category</th>
                  <th className="px-4 py-3 w-[170px]">Account</th>
                  <th className="px-4 py-3 w-[132px] text-right">Amount</th>
                  <th className="px-4 py-3 w-[104px] text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border)]">
                {data.items.map((tx) => {
                  const isEditingRow = inlineDraft?.id === tx.id;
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
                        <td className="px-3 py-2.5 align-top text-right">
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
                      className="transition-colors hover:bg-[var(--surface-hover)]/65"
                    >
                      <td className="px-4 py-3 font-mono-num text-xs text-[var(--text-secondary)] whitespace-nowrap">
                        {formatDisplayDate(tx.date)}
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex items-center gap-2">
                          <span className="font-medium text-[var(--text-primary)] truncate max-w-[260px]">
                            {tx.merchant}
                          </span>
                          {tx.is_refund && (
                            <span className="rounded bg-[var(--positive-bg)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--positive)]">
                              Refund
                            </span>
                          )}
                          {tx.import_batch_id && (
                            <span className="rounded bg-[var(--surface-subtle)] border border-[var(--border)] px-1.5 py-0.5 text-[10px] text-[var(--text-muted)]">
                              CSV
                            </span>
                          )}
                        </div>
                        {tx.note && (
                          <p className="mt-0.5 truncate max-w-[300px] text-xs text-[var(--text-muted)]">
                            {tx.note}
                          </p>
                        )}
                      </td>
                      <td className="px-4 py-3">
                        {tx.type === 'transfer' ? (
                          <span className="inline-flex items-center gap-1.5 rounded-md bg-[var(--transfer-bg)] px-2 py-0.5 text-xs font-medium text-[var(--transfer)]">
                            <CategoryIcon name="repeat" className="h-3 w-3" />
                            <span>
                              {tx.transfer_direction === 'out' ? 'Transfer out' : 'Transfer in'}
                            </span>
                          </span>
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
                      <td className="px-4 py-3">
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
                        className={`px-4 py-3 font-mono-num text-right text-sm font-medium whitespace-nowrap ${amountTone}`}
                      >
                        {formatMinor(signedMinor, tx.account_currency, { showPlus: true })}
                      </td>
                      <td className="px-4 py-3 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => startInlineEdit(tx)}
                            className="rounded-md p-1.5 text-[var(--text-muted)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
                            title="Inline edit"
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
                {formatMinor(deleteTarget.amount_minor, deleteTarget.account_currency)}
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
    </div>
  );
}
