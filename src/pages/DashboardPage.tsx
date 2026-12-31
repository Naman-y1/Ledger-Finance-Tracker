import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowRight,
  ArrowUpRight,
  CalendarClock,
  CheckCircle2,
  PieChart as PieChartIcon,
  Plus,
  Receipt,
  Repeat,
  Users,
} from 'lucide-react';
import { Cell, Pie, PieChart, ResponsiveContainer, Tooltip } from 'recharts';
import type { DashboardResponse } from '@shared/types';
import {
  formatMonthLabel,
  getMonthBounds,
} from '@shared/dates';
import {
  adMonthToBsMonth,
  bsMonthToAdMonth,
  formatBsMonthLabel,
  getBsMonthBounds,
  isValidBsMonthString,
} from '@shared/bsCalendar';
import { api, ApiError } from '../lib/api';
import { useLedger } from '../lib/ledgerContext';
import { useToast } from '../lib/toast';
import { MonthPicker } from '../components/MonthPicker';
import { CategoryIcon } from '../components/CategoryIcon';
import { EmptyState } from '../components/ui/EmptyState';
import { KpiGridSkeleton, SkeletonBox } from '../components/ui/Skeleton';

function DeltaLine({
  pct,
  prevLabel,
  invertColors = false,
}: {
  pct: number | null;
  prevLabel: string;
  invertColors?: boolean;
}) {
  if (pct === null) {
    return <p className="mt-2 text-xs text-[var(--text-muted)]">No data in {prevLabel}</p>;
  }
  const isUp = pct > 0;
  const isFlat = pct === 0;
  const favorable = invertColors ? !isUp : isUp;
  const toneClass = isFlat
    ? 'text-[var(--text-muted)]'
    : favorable
      ? 'text-[var(--positive)]'
      : 'text-[var(--danger)]';
  const sign = pct > 0 ? '+' : '';

  return (
    <p className="mt-2 text-xs text-[var(--text-secondary)]">
      <span className={`font-mono-num font-medium ${toneClass}`}>
        {sign}
        {pct.toFixed(1)}%
      </span>{' '}
      <span className="text-[var(--text-muted)]">vs {prevLabel}</span>
    </p>
  );
}

export function DashboardPage() {
  const {
    revision,
    currency: workspaceCurrency,
    calendarSystem,
    currentPeriodMonth,
    formatMoney,
    formatDate,
    accounts,
    loadingMeta,
    bumpRevision,
    openAddTransaction,
  } = useLedger();

  const [month, setMonth] = useState(currentPeriodMonth);
  const [data, setData] = useState<DashboardResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const toast = useToast();
  const navigate = useNavigate();
  const [loadingSample, setLoadingSample] = useState(false);

  // Sync month cleanly when toggling between AD and BS calendars
  useEffect(() => {
    setMonth((prev) => {
      if (calendarSystem === 'bs') {
        return isValidBsMonthString(prev) ? prev : adMonthToBsMonth(prev);
      }
      return isValidBsMonthString(prev) ? bsMonthToAdMonth(prev) : prev;
    });
  }, [calendarSystem]);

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

  useEffect(() => {
    const validForCal =
      calendarSystem === 'bs' ? isValidBsMonthString(month) : !isValidBsMonthString(month);
    if (!validForCal) return;

    let active = true;
    setLoading(true);
    api
      .getDashboard(month, calendarSystem)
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
  }, [month, calendarSystem, revision]);

  const periodLabel =
    calendarSystem === 'bs' && isValidBsMonthString(month)
      ? formatBsMonthLabel(month)
      : formatMonthLabel(month);

  const prevLabel = data
    ? calendarSystem === 'bs' && isValidBsMonthString(data.previous_month)
      ? formatBsMonthLabel(data.previous_month, true)
      : formatMonthLabel(data.previous_month, true)
    : '';

  const handleSliceClick = (categoryId: string | null) => {
    const { start, end } =
      calendarSystem === 'bs' && isValidBsMonthString(month)
        ? getBsMonthBounds(month)
        : getMonthBounds(month);
    const params = new URLSearchParams({
      type: 'expense',
      from: start,
      to: end,
      categoryId: categoryId ?? 'uncategorized',
    });
    navigate(`/transactions?${params.toString()}`);
  };

  const currency = data?.currency ?? workspaceCurrency;

  return (
    <div className="space-y-6 animate-fade-rise">
      {/* Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-[var(--text-primary)]">
            {periodLabel}
          </h1>
          <p className="mt-0.5 text-sm text-[var(--text-secondary)]">
            Balances, cash flow, upcoming bills, and category spending snapshot
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <MonthPicker value={month} onChange={setMonth} />
          <button
            type="button"
            onClick={() => openAddTransaction()}
            className="hidden sm:inline-flex h-9 items-center gap-1.5 rounded-lg bg-[var(--btn-primary-bg)] px-3.5 text-sm font-medium text-[var(--btn-primary-text)] transition-colors hover:bg-[var(--btn-primary-hover)]"
          >
            <Plus className="h-4 w-4" strokeWidth={1.75} />
            <span>Add transaction</span>
          </button>
        </div>
      </div>

      {/* Actionable alert chips: Pending recurring review & Who Owes Me */}
      {data && (data.pending_recurring_count > 0 || data.shared_owed_summary.owed_minor > 0) && (
        <div className="flex flex-wrap items-center gap-2.5">
          {data.pending_recurring_count > 0 && (
            <Link
              to="/recurring"
              className="inline-flex items-center gap-2 rounded-lg border border-[var(--warning)]/35 bg-[var(--warning-bg)] px-3 py-1.5 text-xs font-medium text-[var(--warning)] hover:opacity-90"
            >
              <CalendarClock className="h-3.5 w-3.5" strokeWidth={1.6} />
              <span>
                {data.pending_recurring_count} recurring{' '}
                {data.pending_recurring_count === 1 ? 'bill' : 'bills'} awaiting review
              </span>
              <ArrowRight className="h-3 w-3" strokeWidth={1.6} />
            </Link>
          )}
          {data.shared_owed_summary.owed_minor > 0 && (
            <Link
              to="/transactions?reimbursementStatus=owed"
              className="inline-flex items-center gap-2 rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--surface-hover)]"
            >
              <Users className="h-3.5 w-3.5 text-[var(--text-secondary)]" strokeWidth={1.6} />
              <span>
                Owed to you:{' '}
                <strong className="font-mono-num text-[var(--positive)]">
                  {formatMoney(data.shared_owed_summary.owed_minor, currency)}
                </strong>{' '}
                ({data.shared_owed_summary.owed_count})
              </span>
              <ArrowRight className="h-3 w-3 text-[var(--text-muted)]" strokeWidth={1.6} />
            </Link>
          )}
        </div>
      )}

      {/* Opt-in onboarding strip when a new user starts with an empty tracker */}
      {!loadingMeta && accounts.length === 0 && (
        <section className="rounded-xl border border-[var(--border-strong)] bg-[var(--surface)] p-5 shadow-[var(--shadow-sm)] flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h2 className="text-sm font-semibold text-[var(--text-primary)]">
              Your tracker is empty and ready
            </h2>
            <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
              Default categories are set up. Add your first account, or load optional sample
              data if you want to explore first.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <Link
              to="/accounts"
              className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[var(--btn-primary-bg)] px-3.5 text-xs font-medium text-[var(--btn-primary-text)] hover:bg-[var(--btn-primary-hover)]"
            >
              <Plus className="h-3.5 w-3.5" strokeWidth={1.75} />
              <span>Create account</span>
            </Link>
            <button
              type="button"
              disabled={loadingSample}
              onClick={handleLoadSample}
              className="inline-flex h-9 items-center rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-3.5 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--surface-hover)] disabled:opacity-50"
            >
              {loadingSample ? 'Loading...' : 'Load sample data'}
            </button>
          </div>
        </section>
      )}

      {/* KPI Strip */}
      {loading && !data ? (
        <KpiGridSkeleton />
      ) : data ? (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-5 shadow-[var(--shadow-sm)]">
            <p className="text-xs font-medium text-[var(--text-secondary)]">Total net balance</p>
            <p className="font-mono-num mt-2 text-2xl font-semibold tracking-tight text-[var(--text-primary)]">
              {formatMoney(data.kpis.total_net_balance_minor, currency)}
            </p>
            <DeltaLine pct={data.kpis.net_balance_change_pct} prevLabel={prevLabel} />
          </div>

          <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-5 shadow-[var(--shadow-sm)]">
            <p className="text-xs font-medium text-[var(--text-secondary)]">Monthly income</p>
            <p className="font-mono-num mt-2 text-2xl font-semibold tracking-tight text-[var(--positive)]">
              {formatMoney(data.kpis.monthly_income_minor, currency)}
            </p>
            <DeltaLine pct={data.kpis.income_change_pct} prevLabel={prevLabel} />
          </div>

          <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-5 shadow-[var(--shadow-sm)]">
            <p className="text-xs font-medium text-[var(--text-secondary)]">Monthly expense</p>
            <p className="font-mono-num mt-2 text-2xl font-semibold tracking-tight text-[var(--text-primary)]">
              {formatMoney(data.kpis.monthly_expense_minor, currency)}
            </p>
            <DeltaLine
              pct={data.kpis.expense_change_pct}
              prevLabel={prevLabel}
              invertColors
            />
          </div>

          <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-5 shadow-[var(--shadow-sm)]">
            <p className="text-xs font-medium text-[var(--text-secondary)]">Net cash flow</p>
            <p
              className={`font-mono-num mt-2 text-2xl font-semibold tracking-tight ${
                data.kpis.net_cash_flow_minor >= 0
                  ? 'text-[var(--positive)]'
                  : 'text-[var(--danger)]'
              }`}
            >
              {formatMoney(data.kpis.net_cash_flow_minor, currency, { showPlus: true })}
            </p>
            <DeltaLine pct={data.kpis.net_cash_flow_change_pct} prevLabel={prevLabel} />
          </div>
        </div>
      ) : null}

      {/* Upcoming Bills & Cash Flow Projection Strip */}
      {data && (
        <section className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-5 shadow-[var(--shadow-sm)] space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold text-[var(--text-primary)]">
                Upcoming bills & end-of-month projection
              </h2>
              <p className="text-xs text-[var(--text-muted)]">
                Next 30 days through{' '}
                <span className="font-mono-num">
                  {formatDate(data.cash_flow_projection.horizon_end_date)}
                </span>
              </p>
            </div>
            <Link
              to="/recurring"
              className="inline-flex items-center gap-1 text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            >
              <span>Manage recurring</span>
              <ArrowRight className="h-3.5 w-3.5" strokeWidth={1.6} />
            </Link>
          </div>

          {/* Projection equation strip */}
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 rounded-lg border border-[var(--border)] bg-[var(--surface-subtle)] p-3.5">
            <div>
              <p className="text-[11px] text-[var(--text-muted)]">Current balance</p>
              <p className="font-mono-num mt-0.5 text-sm font-semibold text-[var(--text-primary)]">
                {formatMoney(data.cash_flow_projection.current_balance_minor, currency)}
              </p>
            </div>
            <div>
              <p className="text-[11px] text-[var(--text-muted)]">+ Expected income</p>
              <p className="font-mono-num mt-0.5 text-sm font-semibold text-[var(--positive)]">
                {formatMoney(data.cash_flow_projection.expected_income_minor, currency, {
                  showPlus: true,
                })}
              </p>
            </div>
            <div>
              <p className="text-[11px] text-[var(--text-muted)]">− Upcoming bills</p>
              <p className="font-mono-num mt-0.5 text-sm font-semibold text-[var(--danger)]">
                {formatMoney(-data.cash_flow_projection.upcoming_bills_minor, currency)}
              </p>
            </div>
            <div>
              <p className="text-[11px] text-[var(--text-muted)]">= Projected EOM</p>
              <p
                className={`font-mono-num mt-0.5 text-sm font-semibold ${
                  data.cash_flow_projection.projected_end_of_month_minor >= 0
                    ? 'text-[var(--text-primary)]'
                    : 'text-[var(--danger)]'
                }`}
              >
                {formatMoney(data.cash_flow_projection.projected_end_of_month_minor, currency)}
              </p>
            </div>
          </div>

          {data.upcoming_bills.length > 0 ? (
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {data.upcoming_bills.slice(0, 6).map((b, idx) => (
                <div
                  key={`${b.rule_id}-${b.due_date}-${idx}`}
                  className="flex items-center justify-between gap-3 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3.5 py-2.5 text-xs"
                >
                  <div className="min-w-0">
                    <p className="truncate font-medium text-[var(--text-primary)]">{b.name}</p>
                    <p className="font-mono-num text-[11px] text-[var(--text-muted)]">
                      {formatDate(b.due_date)} ·{' '}
                      {b.days_until === 0 ? 'Due today' : `in ${b.days_until}d`}
                    </p>
                  </div>
                  <span
                    className={`font-mono-num font-semibold shrink-0 ${
                      b.type === 'income'
                        ? 'text-[var(--positive)]'
                        : b.type === 'transfer'
                          ? 'text-[var(--transfer)]'
                          : 'text-[var(--text-primary)]'
                    }`}
                  >
                    {formatMoney(
                      b.type === 'expense' ? -b.amount_minor : b.amount_minor,
                      b.currency,
                      { showPlus: b.type === 'income' }
                    )}
                  </span>
                </div>
              ))}
            </div>
          ) : (
            <div className="flex items-center justify-between text-xs text-[var(--text-muted)]">
              <span className="inline-flex items-center gap-1.5">
                <Repeat className="h-3.5 w-3.5" strokeWidth={1.6} />
                <span>No upcoming recurring bills scheduled in the next 30 days</span>
              </span>
              <Link to="/recurring" className="font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]">
                Add rule
              </Link>
            </div>
          )}
        </section>
      )}

      {/* Middle asymmetric grid: Donut chart + Budget alerts */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Spending by Category */}
        <section className="lg:col-span-7 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-5 sm:p-6 shadow-[var(--shadow-sm)]">
          <div className="flex items-center justify-between gap-2 mb-4">
            <div>
              <h2 className="text-sm font-semibold text-[var(--text-primary)]">
                Spending by category
              </h2>
              <p className="text-xs text-[var(--text-muted)]">
                Includes split line items · Click any slice to filter transactions
              </p>
            </div>
            <Link
              to="/reports"
              className="inline-flex items-center gap-1 text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors"
            >
              <span>Full report</span>
              <ArrowUpRight className="h-3.5 w-3.5" strokeWidth={1.6} />
            </Link>
          </div>

          {loading && !data ? (
            <div className="flex flex-col sm:flex-row items-center gap-6 py-4">
              <SkeletonBox className="h-52 w-52 rounded-full shrink-0" />
              <div className="flex-1 w-full space-y-3">
                {[0, 1, 2, 3, 4].map((i) => (
                  <SkeletonBox key={i} className="h-5 w-full" />
                ))}
              </div>
            </div>
          ) : data && data.spending_by_category.length > 0 ? (
            <div className="grid grid-cols-1 gap-6 md:grid-cols-12 items-center">
              <div className="md:col-span-5 relative h-[220px]">
                <ResponsiveContainer width="100%" height="100%">
                  <PieChart>
                    <Pie
                      data={data.spending_by_category}
                      dataKey="amount_minor"
                      nameKey="category_name"
                      cx="50%"
                      cy="50%"
                      innerRadius={62}
                      outerRadius={94}
                      paddingAngle={2}
                      strokeWidth={0}
                      onClick={(entry) =>
                        handleSliceClick(entry?.category_id ?? null)
                      }
                      className="cursor-pointer outline-none"
                    >
                      {data.spending_by_category.map((entry) => (
                        <Cell
                          key={entry.category_id ?? 'uncategorized'}
                          fill={entry.category_color}
                        />
                      ))}
                    </Pie>
                    <Tooltip
                      content={({ active, payload }) => {
                        if (!active || !payload?.length) return null;
                        const item = payload[0]
                          .payload as DashboardResponse['spending_by_category'][number];
                        return (
                          <div className="rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-3 py-2 text-xs shadow-[var(--shadow-modal)]">
                            <p className="font-medium text-[var(--text-primary)]">
                              {item.category_name}
                            </p>
                            <p className="font-mono-num mt-0.5 text-[var(--text-secondary)]">
                              {formatMoney(item.amount_minor, currency)} ({item.share_pct.toFixed(1)}%)
                            </p>
                          </div>
                        );
                      }}
                    />
                  </PieChart>
                </ResponsiveContainer>
                <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center text-center">
                  <span className="text-[11px] text-[var(--text-muted)]">Total spent</span>
                  <span className="font-mono-num text-sm font-semibold text-[var(--text-primary)]">
                    {formatMoney(data.kpis.monthly_expense_minor, currency)}
                  </span>
                </div>
              </div>

              <div className="md:col-span-7 space-y-1.5">
                {data.spending_by_category.map((item) => (
                  <button
                    key={item.category_id ?? 'uncategorized'}
                    type="button"
                    onClick={() => handleSliceClick(item.category_id)}
                    className="flex w-full items-center justify-between gap-3 rounded-lg px-2.5 py-2 text-left text-sm transition-colors hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                  >
                    <span className="flex items-center gap-2.5 min-w-0">
                      <span
                        className="h-2.5 w-2.5 rounded-full shrink-0"
                        style={{ backgroundColor: item.category_color }}
                      />
                      <span className="truncate font-medium text-[var(--text-primary)]">
                        {item.category_name}
                      </span>
                    </span>
                    <span className="flex items-center gap-3 shrink-0 font-mono-num text-xs">
                      <span className="text-[var(--text-muted)]">
                        {item.share_pct.toFixed(1)}%
                      </span>
                      <span className="font-medium text-[var(--text-primary)] w-24 text-right">
                        {formatMoney(item.amount_minor, currency)}
                      </span>
                    </span>
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <EmptyState
              compact
              icon={PieChartIcon}
              title="No expenses in this period"
              description="Record an expense or import a CSV statement to see category breakdowns."
              action={
                <button
                  type="button"
                  onClick={() => openAddTransaction({ type: 'expense' })}
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-[var(--btn-primary-bg)] px-3 text-xs font-medium text-[var(--btn-primary-text)]"
                >
                  <Plus className="h-3.5 w-3.5" strokeWidth={1.75} />
                  <span>Add expense</span>
                </button>
              }
            />
          )}
        </section>

        {/* Budget Alerts */}
        <section className="lg:col-span-5 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-5 sm:p-6 shadow-[var(--shadow-sm)] flex flex-col">
          <div className="flex items-center justify-between gap-2 mb-4">
            <div>
              <h2 className="text-sm font-semibold text-[var(--text-primary)]">
                Budget alerts
              </h2>
              <p className="text-xs text-[var(--text-muted)]">
                Categories at 80% or more of monthly limit
              </p>
            </div>
            <Link
              to="/budgets"
              className="inline-flex items-center gap-1 text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            >
              <span>Manage</span>
              <ArrowRight className="h-3.5 w-3.5" strokeWidth={1.6} />
            </Link>
          </div>

          {loading && !data ? (
            <div className="space-y-4">
              {[0, 1, 2].map((i) => (
                <SkeletonBox key={i} className="h-14 w-full" />
              ))}
            </div>
          ) : data && data.budget_alerts.length > 0 ? (
            <div className="space-y-3">
              {data.budget_alerts.map((alert) => {
                const isOver = alert.percent_used >= 100;
                const barWidth = Math.min(100, alert.percent_used);
                return (
                  <div
                    key={alert.category_id}
                    className="rounded-lg border border-[var(--border)] bg-[var(--surface-subtle)] p-3.5"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <AlertTriangle
                          className={`h-4 w-4 shrink-0 ${
                            isOver ? 'text-[var(--danger)]' : 'text-[var(--warning)]'
                          }`}
                          strokeWidth={1.6}
                        />
                        <span className="truncate text-sm font-medium text-[var(--text-primary)]">
                          {alert.category_name}
                        </span>
                      </div>
                      <span
                        className={`font-mono-num rounded-md px-1.5 py-0.5 text-xs font-medium ${
                          isOver
                            ? 'bg-[var(--danger-bg)] text-[var(--danger)]'
                            : 'bg-[var(--warning-bg)] text-[var(--warning)]'
                        }`}
                      >
                        {alert.percent_used.toFixed(0)}%
                      </span>
                    </div>

                    <div className="mt-2.5 h-1.5 w-full overflow-hidden rounded-full bg-[var(--border)]">
                      <div
                        className={`h-full rounded-full ${
                          isOver ? 'bg-[var(--danger)]' : 'bg-[var(--warning)]'
                        }`}
                        style={{ width: `${barWidth}%` }}
                      />
                    </div>

                    <div className="mt-2 flex items-center justify-between font-mono-num text-xs text-[var(--text-secondary)]">
                      <span>{formatMoney(alert.spent_minor, currency)} spent</span>
                      <span>
                        of {formatMoney(alert.effective_limit_minor, currency)}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="flex-1 flex items-center justify-center">
              <EmptyState
                compact
                icon={CheckCircle2}
                title="All budgets under 80%"
                description="No category is close to exceeding its monthly limit."
              />
            </div>
          )}
        </section>
      </div>

      {/* Recent Transactions */}
      <section className="rounded-xl border border-[var(--border)] bg-[var(--surface)] shadow-[var(--shadow-sm)] overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border)] px-5 py-4">
          <div>
            <h2 className="text-sm font-semibold text-[var(--text-primary)]">
              Recent transactions
            </h2>
            <p className="text-xs text-[var(--text-muted)]">
              Latest 5 entries in {periodLabel}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => openAddTransaction()}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-3 text-xs font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--surface-hover)]"
            >
              <Plus className="h-3.5 w-3.5" strokeWidth={1.75} />
              <span>Add transaction</span>
            </button>
            <Link
              to="/transactions"
              className="inline-flex h-8 items-center gap-1 rounded-lg px-2.5 text-xs font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
            >
              <span>View all</span>
              <ArrowRight className="h-3.5 w-3.5" strokeWidth={1.6} />
            </Link>
          </div>
        </div>

        {loading && !data ? (
          <div className="divide-y divide-[var(--border)]">
            {[0, 1, 2, 3, 4].map((i) => (
              <div key={i} className="flex items-center gap-4 px-5 py-3.5">
                <SkeletonBox className="h-4 w-24" />
                <SkeletonBox className="h-4 w-44" />
                <SkeletonBox className="h-4 w-20 ml-auto" />
              </div>
            ))}
          </div>
        ) : data && data.recent_transactions.length > 0 ? (
          <div className="divide-y divide-[var(--border)]">
            {data.recent_transactions.map((tx) => {
              const isCredit =
                tx.type === 'income' ||
                (tx.type === 'expense' && tx.is_refund) ||
                (tx.type === 'transfer' && tx.transfer_direction === 'in');
              const amountColor =
                tx.type === 'transfer'
                  ? 'text-[var(--transfer)]'
                  : isCredit
                    ? 'text-[var(--positive)]'
                    : 'text-[var(--text-primary)]';
              const signedMinor = isCredit ? tx.amount_minor : -tx.amount_minor;

              return (
                <div
                  key={tx.id}
                  onClick={() => openAddTransaction({ editTransaction: tx })}
                  className="flex cursor-pointer items-center justify-between gap-4 px-5 py-3.5 text-sm transition-colors hover:bg-[var(--surface-hover)]"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-[var(--border)] bg-[var(--surface-subtle)] text-[var(--text-secondary)]">
                      <CategoryIcon
                        name={tx.type === 'transfer' ? 'repeat' : tx.category_icon}
                        className="h-4 w-4"
                      />
                    </div>
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <p className="truncate font-medium text-[var(--text-primary)]">
                          {tx.merchant}
                        </p>
                        {tx.splits.length > 0 && (
                          <span className="rounded bg-[var(--surface-subtle)] border border-[var(--border)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)]">
                            {tx.splits.length} splits
                          </span>
                        )}
                        {tx.is_refund && (
                          <span className="rounded bg-[var(--positive-bg)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--positive)]">
                            Refund
                          </span>
                        )}
                        {tx.reimbursement_status === 'owed' && (
                          <span className="rounded bg-[var(--warning-bg)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--warning)]">
                            Owed
                          </span>
                        )}
                      </div>
                      <p className="truncate text-xs text-[var(--text-muted)]">
                        {tx.account_name}
                        {tx.type === 'transfer' && tx.counterpart_account_name
                          ? tx.transfer_direction === 'out'
                            ? ` → ${tx.counterpart_account_name}`
                            : ` ← ${tx.counterpart_account_name}`
                          : tx.splits.length > 0
                            ? ' · Split across categories'
                            : tx.category_name
                              ? ` · ${tx.category_name}`
                              : ' · Uncategorized'}
                      </p>
                    </div>
                  </div>

                  <div className="text-right shrink-0">
                    <p className={`font-mono-num text-sm font-medium ${amountColor}`}>
                      {formatMoney(signedMinor, tx.account_currency, { showPlus: true })}
                    </p>
                    <p className="font-mono-num text-xs text-[var(--text-muted)]">
                      {formatDate(tx.date)}
                    </p>
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          <EmptyState
            compact
            icon={Receipt}
            title="No transactions recorded in this period"
            description="Add your first income, expense, or transfer to populate the ledger."
            action={
              <button
                type="button"
                onClick={() => openAddTransaction()}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-[var(--btn-primary-bg)] px-3 text-xs font-medium text-[var(--btn-primary-text)]"
              >
                <Plus className="h-3.5 w-3.5" strokeWidth={1.75} />
                <span>Add transaction</span>
              </button>
            }
          />
        )}
      </section>
    </div>
  );
}
