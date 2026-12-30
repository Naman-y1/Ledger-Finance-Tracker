import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Check, Copy, Pencil, PieChart, Tags, Trash2, X } from 'lucide-react';
import type { BudgetStatus, BudgetsResponse } from '@shared/types';
import { formatMonthLabel, getCurrentMonth, getMonthBounds } from '@shared/dates';
import {
  formatMinor,
  minorToInputString,
  parseMoneyToMinor,
} from '@shared/money';
import { api, ApiError } from '../lib/api';
import { useLedger } from '../lib/ledgerContext';
import { useToast } from '../lib/toast';
import { MonthPicker } from '../components/MonthPicker';
import { CategoryIcon } from '../components/CategoryIcon';
import { KpiGridSkeleton, SkeletonBox } from '../components/ui/Skeleton';
import { EmptyState } from '../components/ui/EmptyState';
import { CategoryManagerModal } from '../components/CategoryManagerModal';

export function BudgetsPage() {
  const [month, setMonth] = useState(getCurrentMonth);
  const [data, setData] = useState<BudgetsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [editingCatId, setEditingCatId] = useState<string | null>(null);
  const [limitInput, setLimitInput] = useState('');
  const [savingCatId, setSavingCatId] = useState<string | null>(null);
  const [copying, setCopying] = useState(false);
  const [catModalOpen, setCatModalOpen] = useState(false);

  const { revision, currency: workspaceCurrency, bumpRevision } = useLedger();
  const toast = useToast();

  useEffect(() => {
    let active = true;
    setLoading(true);
    api
      .getBudgets(month)
      .then((res) => {
        if (active) setData(res);
      })
      .catch(() => {
        if (active) setData(null);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [month, revision]);

  const startEditLimit = (item: BudgetStatus) => {
    setEditingCatId(item.category_id);
    setLimitInput(item.has_budget ? minorToInputString(item.limit_minor) : '');
  };

  const saveBudgetLimit = async (item: BudgetStatus) => {
    const parsed = parseMoneyToMinor(limitInput);
    if (!parsed || parsed.isNegative) {
      toast.error('Enter a valid non-negative monthly limit');
      return;
    }

    setSavingCatId(item.category_id);
    try {
      const updated = await api.upsertBudget({
        category_id: item.category_id,
        month,
        limit_minor: parsed.minor,
        rollover_enabled: item.rollover_enabled,
      });
      setData(updated);
      setEditingCatId(null);
      bumpRevision();
      toast.success(`Saved ${item.category_name} budget`);
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'Failed to save budget');
    } finally {
      setSavingCatId(null);
    }
  };

  const toggleRollover = async (item: BudgetStatus) => {
    setSavingCatId(item.category_id);
    try {
      const updated = await api.upsertBudget({
        category_id: item.category_id,
        month,
        limit_minor: item.limit_minor,
        rollover_enabled: !item.rollover_enabled,
      });
      setData(updated);
      bumpRevision();
      toast.success(
        !item.rollover_enabled
          ? `Enabled rollover for ${item.category_name}`
          : `Disabled rollover for ${item.category_name}`
      );
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'Failed to update rollover');
    } finally {
      setSavingCatId(null);
    }
  };

  const removeBudget = async (item: BudgetStatus) => {
    if (!item.budget_id) return;
    setSavingCatId(item.category_id);
    try {
      await api.deleteBudget(item.budget_id);
      bumpRevision();
      toast.success(`Removed ${item.category_name} budget limit`);
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'Failed to remove budget');
    } finally {
      setSavingCatId(null);
    }
  };

  const handleCopyPrevious = async () => {
    setCopying(true);
    try {
      const res = await api.copyPreviousBudgets(month);
      setData(res.budgets);
      bumpRevision();
      if (res.copied === 0) {
        toast.info('No budgets found in the previous month');
      } else {
        toast.success(`Copied ${res.copied} category budgets from previous month`);
      }
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'Could not copy budgets');
    } finally {
      setCopying(false);
    }
  };

  const currency = data?.currency ?? workspaceCurrency;
  const { start, end } = getMonthBounds(month);

  return (
    <div className="space-y-6 animate-fade-rise">
      {/* Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-[var(--text-primary)]">
            Monthly budgets
          </h1>
          <p className="mt-0.5 text-sm text-[var(--text-secondary)]">
            Track category limits for {formatMonthLabel(month)} with optional rollover
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <MonthPicker value={month} onChange={setMonth} />
          <button
            type="button"
            disabled={copying}
            onClick={handleCopyPrevious}
            className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-3 text-xs font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--surface-hover)] disabled:opacity-50"
          >
            <Copy className="h-3.5 w-3.5 text-[var(--text-secondary)]" strokeWidth={1.6} />
            <span>Copy previous month</span>
          </button>
          <button
            type="button"
            onClick={() => setCatModalOpen(true)}
            className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-3 text-xs font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--surface-hover)]"
          >
            <Tags className="h-3.5 w-3.5 text-[var(--text-secondary)]" strokeWidth={1.6} />
            <span>Categories</span>
          </button>
        </div>
      </div>

      {/* Summary strip */}
      {loading && !data ? (
        <KpiGridSkeleton />
      ) : data ? (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-5 shadow-[var(--shadow-sm)]">
            <p className="text-xs font-medium text-[var(--text-secondary)]">Total budgeted</p>
            <p className="font-mono-num mt-2 text-2xl font-semibold tracking-tight text-[var(--text-primary)]">
              {formatMinor(data.summary.total_effective_budget_minor, currency)}
            </p>
            <p className="mt-1.5 text-xs text-[var(--text-muted)]">
              {data.summary.total_rollover_minor > 0 ? (
                <>
                  Base{' '}
                  <span className="font-mono-num">
                    {formatMinor(data.summary.total_budgeted_minor, currency)}
                  </span>{' '}
                  +{' '}
                  <span className="font-mono-num text-[var(--positive)]">
                    {formatMinor(data.summary.total_rollover_minor, currency)}
                  </span>{' '}
                  rollover
                </>
              ) : (
                'Effective monthly limits'
              )}
            </p>
          </div>

          <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-5 shadow-[var(--shadow-sm)]">
            <p className="text-xs font-medium text-[var(--text-secondary)]">Total spent</p>
            <p className="font-mono-num mt-2 text-2xl font-semibold tracking-tight text-[var(--text-primary)]">
              {formatMinor(data.summary.total_spent_budgeted_minor, currency)}
            </p>
            <p className="mt-1.5 text-xs text-[var(--text-muted)]">
              Transfers strictly excluded
            </p>
          </div>

          <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-5 shadow-[var(--shadow-sm)]">
            <p className="text-xs font-medium text-[var(--text-secondary)]">Remaining</p>
            <p
              className={`font-mono-num mt-2 text-2xl font-semibold tracking-tight ${
                data.summary.total_remaining_minor < 0
                  ? 'text-[var(--danger)]'
                  : 'text-[var(--positive)]'
              }`}
            >
              {formatMinor(data.summary.total_remaining_minor, currency)}
            </p>
            <p className="mt-1.5 text-xs text-[var(--text-muted)]">
              {data.summary.total_remaining_minor < 0 ? 'Over total budget' : 'Headroom left'}
            </p>
          </div>

          <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-5 shadow-[var(--shadow-sm)]">
            <p className="text-xs font-medium text-[var(--text-secondary)]">
              Categories over budget
            </p>
            <p
              className={`font-mono-num mt-2 text-2xl font-semibold tracking-tight ${
                data.summary.categories_over_budget > 0
                  ? 'text-[var(--danger)]'
                  : 'text-[var(--text-primary)]'
              }`}
            >
              {data.summary.categories_over_budget}
            </p>
            <p className="mt-1.5 text-xs text-[var(--text-muted)]">
              {data.summary.categories_warning} approaching limit (80–99%)
            </p>
          </div>
        </div>
      ) : null}

      {/* Category Budget Rows */}
      {loading && !data ? (
        <div className="space-y-3">
          {[0, 1, 2, 3, 4].map((i) => (
            <SkeletonBox key={i} className="h-24 w-full" />
          ))}
        </div>
      ) : data && data.items.length > 0 ? (
        <div className="divide-y divide-[var(--border)] rounded-xl border border-[var(--border)] bg-[var(--surface)] shadow-[var(--shadow-sm)]">
          {data.items.map((item) => {
            const isEditing = editingCatId === item.category_id;
            const isSaving = savingCatId === item.category_id;

            const barColor =
              item.status === 'over'
                ? 'bg-[var(--danger)]'
                : item.status === 'warning'
                  ? 'bg-[var(--warning)]'
                  : 'bg-[var(--positive)]';

            const pctBadgeTone =
              item.status === 'over'
                ? 'bg-[var(--danger-bg)] text-[var(--danger)]'
                : item.status === 'warning'
                  ? 'bg-[var(--warning-bg)] text-[var(--warning)]'
                  : item.status === 'ok'
                    ? 'bg-[var(--positive-bg)] text-[var(--positive)]'
                    : 'bg-[var(--surface-subtle)] text-[var(--text-muted)]';

            const txDrillUrl = `/transactions?type=expense&categoryId=${encodeURIComponent(
              item.category_id
            )}&from=${start}&to=${end}`;

            return (
              <div key={item.category_id} className="p-5 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  {/* Category name + icon */}
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-[var(--border)] bg-[var(--surface-subtle)] text-[var(--text-secondary)]">
                      <CategoryIcon name={item.category_icon} className="h-4 w-4" />
                    </div>
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span
                          className="h-2 w-2 rounded-full shrink-0"
                          style={{ backgroundColor: item.category_color }}
                        />
                        <h2 className="truncate text-sm font-semibold text-[var(--text-primary)]">
                          {item.category_name}
                        </h2>
                        {item.has_budget && (
                          <span
                            className={`font-mono-num rounded-md px-1.5 py-0.5 text-[11px] font-medium ${pctBadgeTone}`}
                          >
                            {item.percent_used.toFixed(0)}%
                          </span>
                        )}
                      </div>
                      {item.rollover_enabled && (
                        <p className="mt-0.5 text-xs text-[var(--text-muted)]">
                          {item.rollover_minor > 0 ? (
                            <>
                              Base{' '}
                              <span className="font-mono-num">
                                {formatMinor(item.limit_minor, currency)}
                              </span>{' '}
                              +{' '}
                              <span className="font-mono-num text-[var(--positive)]">
                                {formatMinor(item.rollover_minor, currency)}
                              </span>{' '}
                              rollover ={' '}
                              <span className="font-mono-num text-[var(--text-primary)]">
                                {formatMinor(item.effective_limit_minor, currency)}
                              </span>
                            </>
                          ) : (
                            'Rollover enabled (no unspent surplus from prior month)'
                          )}
                        </p>
                      )}
                    </div>
                  </div>

                  {/* Controls: Rollover toggle + Limit editor */}
                  <div className="flex flex-wrap items-center gap-3">
                    {item.has_budget && (
                      <label className="inline-flex items-center gap-2 text-xs text-[var(--text-secondary)] cursor-pointer select-none">
                        <input
                          type="checkbox"
                          checked={item.rollover_enabled}
                          disabled={isSaving}
                          onChange={() => toggleRollover(item)}
                          className="h-3.5 w-3.5 rounded accent-[var(--accent)]"
                        />
                        <span>Rollover</span>
                      </label>
                    )}

                    {isEditing ? (
                      <form
                        onSubmit={(e) => {
                          e.preventDefault();
                          void saveBudgetLimit(item);
                        }}
                        className="inline-flex items-center gap-1.5"
                      >
                        <input
                          type="text"
                          inputMode="decimal"
                          autoFocus
                          value={limitInput}
                          onChange={(e) => setLimitInput(e.target.value)}
                          placeholder="0.00"
                          className="font-mono-num h-8 w-28 rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-2.5 text-right text-xs text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                        />
                        <button
                          type="submit"
                          disabled={isSaving}
                          className="flex h-8 w-8 items-center justify-center rounded-lg bg-[var(--btn-primary-bg)] text-[var(--btn-primary-text)] hover:bg-[var(--btn-primary-hover)] disabled:opacity-50"
                          aria-label="Save budget limit"
                        >
                          <Check className="h-3.5 w-3.5" strokeWidth={1.75} />
                        </button>
                        <button
                          type="button"
                          onClick={() => setEditingCatId(null)}
                          className="flex h-8 w-8 items-center justify-center rounded-lg border border-[var(--border-strong)] text-[var(--text-secondary)] hover:bg-[var(--surface-hover)]"
                          aria-label="Cancel budget edit"
                        >
                          <X className="h-3.5 w-3.5" strokeWidth={1.75} />
                        </button>
                      </form>
                    ) : (
                      <div className="inline-flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => startEditLimit(item)}
                          className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-2.5 text-xs font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--surface-hover)]"
                        >
                          <Pencil className="h-3 w-3 text-[var(--text-secondary)]" strokeWidth={1.6} />
                          <span>{item.has_budget ? 'Edit limit' : 'Set limit'}</span>
                        </button>
                        {item.has_budget && (
                          <button
                            type="button"
                            disabled={isSaving}
                            onClick={() => removeBudget(item)}
                            className="flex h-8 w-8 items-center justify-center rounded-lg text-[var(--text-muted)] transition-colors hover:bg-[var(--danger-bg)] hover:text-[var(--danger)]"
                            title="Remove budget limit"
                            aria-label={`Remove budget for ${item.category_name}`}
                          >
                            <Trash2 className="h-3.5 w-3.5" strokeWidth={1.6} />
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                </div>

                {/* Progress bar + exact minor-unit breakdown */}
                {item.has_budget ? (
                  <div className="space-y-2">
                    <div className="h-2 w-full overflow-hidden rounded-full bg-[var(--surface-subtle)] border border-[var(--border)]">
                      <div
                        className={`h-full rounded-full transition-[width] duration-300 ${barColor}`}
                        style={{ width: `${Math.min(100, Math.max(0, item.percent_used))}%` }}
                      />
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                      <div className="flex items-center gap-4">
                        <Link
                          to={txDrillUrl}
                          className="text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:underline"
                        >
                          Spent{' '}
                          <span className="font-mono-num font-medium text-[var(--text-primary)]">
                            {formatMinor(item.spent_minor, currency)}
                          </span>
                        </Link>
                        <span className="text-[var(--text-secondary)]">
                          Limit{' '}
                          <span className="font-mono-num font-medium text-[var(--text-primary)]">
                            {formatMinor(item.effective_limit_minor, currency)}
                          </span>
                        </span>
                      </div>
                      <span
                        className={`font-mono-num font-medium ${
                          item.remaining_minor < 0
                            ? 'text-[var(--danger)]'
                            : 'text-[var(--text-secondary)]'
                        }`}
                      >
                        {item.remaining_minor < 0
                          ? `Over by ${formatMinor(Math.abs(item.remaining_minor), currency)}`
                          : `${formatMinor(item.remaining_minor, currency)} remaining`}
                      </span>
                    </div>
                  </div>
                ) : (
                  <div className="flex items-center justify-between text-xs text-[var(--text-muted)]">
                    <span>No limit configured for {formatMonthLabel(month)}</span>
                    <Link
                      to={txDrillUrl}
                      className="font-mono-num text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                    >
                      {formatMinor(item.spent_minor, currency)} spent
                    </Link>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      ) : (
        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)]">
          <EmptyState
            icon={PieChart}
            title="No expense categories"
            description="Create an expense category first to configure monthly spending limits."
            action={
              <button
                type="button"
                onClick={() => setCatModalOpen(true)}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[var(--btn-primary-bg)] px-4 text-sm font-medium text-[var(--btn-primary-text)]"
              >
                Manage categories
              </button>
            }
          />
        </div>
      )}

      <CategoryManagerModal open={catModalOpen} onClose={() => setCatModalOpen(false)} />
    </div>
  );
}
