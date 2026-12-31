import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  BarChart3,
  Download,
  Landmark,
  Store,
  TrendingUp,
} from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import type { ReportsResponse } from '@shared/types';
import { formatMonthLabel, getMonthBounds } from '@shared/dates';
import {
  adMonthToBsMonth,
  bsMonthToAdMonth,
  formatBsMonthLabel,
  getBsMonthBounds,
  isValidBsMonthString,
} from '@shared/bsCalendar';
import { api } from '../lib/api';
import { useTheme } from '../lib/theme';
import { useLedger } from '../lib/ledgerContext';
import { useToast } from '../lib/toast';
import { exportReportCsv, exportReportJson } from '../lib/export';
import { MonthPicker } from '../components/MonthPicker';
import { EmptyState } from '../components/ui/EmptyState';
import { SkeletonBox, TableSkeleton } from '../components/ui/Skeleton';

export function ReportsPage() {
  const {
    revision,
    currency: workspaceCurrency,
    calendarSystem,
    currentPeriodMonth,
    formatMoney,
  } = useLedger();

  const [month, setMonth] = useState(currentPeriodMonth);
  const [netWorthMonths, setNetWorthMonths] = useState<6 | 12 | 24>(12);
  const [data, setData] = useState<ReportsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const { theme } = useTheme();
  const toast = useToast();
  const navigate = useNavigate();

  useEffect(() => {
    setMonth((prev) => {
      if (calendarSystem === 'bs') {
        return isValidBsMonthString(prev) ? prev : adMonthToBsMonth(prev);
      }
      return isValidBsMonthString(prev) ? bsMonthToAdMonth(prev) : prev;
    });
  }, [calendarSystem]);

  useEffect(() => {
    const validForCal =
      calendarSystem === 'bs' ? isValidBsMonthString(month) : !isValidBsMonthString(month);
    if (!validForCal) return;

    let active = true;
    setLoading(true);
    api
      .getReports(month, calendarSystem, netWorthMonths)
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
  }, [month, calendarSystem, netWorthMonths, revision]);

  const currency = data?.currency ?? workspaceCurrency;
  const isDark = theme === 'dark';

  const chartColors = {
    grid: isDark ? 'rgba(244,244,245,0.08)' : 'rgba(24,24,27,0.08)',
    axis: isDark ? '#a1a1aa' : '#71717a',
    income: isDark ? '#34d399' : '#15803d',
    expense: isDark ? '#f87171' : '#dc2626',
    line: isDark ? '#e4e4e7' : '#18181b',
    assets: isDark ? '#60a5fa' : '#1d4ed8',
    zeroLine: isDark ? 'rgba(244,244,245,0.2)' : 'rgba(24,24,27,0.2)',
  };

  const isBsMonth = calendarSystem === 'bs' && isValidBsMonthString(month);
  const periodLabel = isBsMonth ? formatBsMonthLabel(month) : formatMonthLabel(month);
  const formatPeriodShort = (m: string) =>
    calendarSystem === 'bs' && isValidBsMonthString(m)
      ? formatBsMonthLabel(m, true)
      : formatMonthLabel(m, true);

  const hasSixMonthActivity = Boolean(
    data?.six_month_series.some((s) => s.income_minor > 0 || s.expense_minor > 0)
  );
  const hasNetWorthHistory = Boolean(
    data?.net_worth_series.some(
      (n) => n.assets_minor !== 0 || n.liabilities_minor !== 0 || n.net_worth_minor !== 0
    )
  );
  const latestNw =
    data && data.net_worth_series.length > 0
      ? data.net_worth_series[data.net_worth_series.length - 1]
      : null;

  const handleCategoryDrilldown = (categoryId: string | null) => {
    const { start, end } = isBsMonth ? getBsMonthBounds(month) : getMonthBounds(month);
    const params = new URLSearchParams({
      type: 'expense',
      from: start,
      to: end,
      categoryId: categoryId ?? 'uncategorized',
    });
    navigate(`/transactions?${params.toString()}`);
  };

  const handleExport = (format: 'csv' | 'json') => {
    if (!data) return;
    if (format === 'csv') {
      exportReportCsv(data);
    } else {
      exportReportJson(data);
    }
    toast.success(`Exported ${periodLabel} report as ${format.toUpperCase()}`);
  };

  return (
    <div className="space-y-6 animate-fade-rise">
      {/* Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-[var(--text-primary)]">
            Reports
          </h1>
          <p className="mt-0.5 text-sm text-[var(--text-secondary)]">
            Cash flow trends, net worth over time, top merchants, and category deltas
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <MonthPicker value={month} onChange={setMonth} />
          <button
            type="button"
            disabled={!data}
            onClick={() => handleExport('csv')}
            className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-3 text-xs font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--surface-hover)] disabled:opacity-50"
          >
            <Download className="h-3.5 w-3.5 text-[var(--text-secondary)]" strokeWidth={1.6} />
            <span>CSV</span>
          </button>
          <button
            type="button"
            disabled={!data}
            onClick={() => handleExport('json')}
            className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-3 text-xs font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--surface-hover)] disabled:opacity-50"
          >
            <Download className="h-3.5 w-3.5 text-[var(--text-secondary)]" strokeWidth={1.6} />
            <span>JSON</span>
          </button>
        </div>
      </div>

      {/* Net Worth Over Time Chart (Assets minus Liabilities over 6 / 12 / 24 months) */}
      <section className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-5 sm:p-6 shadow-[var(--shadow-sm)] space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-[var(--text-primary)]">
              Net worth history ({netWorthMonths} months)
            </h2>
            <p className="text-xs text-[var(--text-muted)]">
              Assets minus liabilities converted via dated FX snapshots into {currency}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <div className="flex items-center gap-3 text-xs text-[var(--text-secondary)]">
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2 w-2 rounded-full" style={{ backgroundColor: chartColors.line }} />
                <span>Net worth</span>
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2 w-2 rounded-full" style={{ backgroundColor: chartColors.income }} />
                <span>Assets</span>
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2 w-2 rounded-full" style={{ backgroundColor: chartColors.expense }} />
                <span>Liabilities</span>
              </span>
            </div>

            <div className="inline-flex rounded-lg border border-[var(--border-strong)] bg-[var(--surface-subtle)] p-0.5 text-xs">
              {([6, 12, 24] as const).map((n) => (
                <button
                  key={n}
                  type="button"
                  onClick={() => setNetWorthMonths(n)}
                  className={`rounded-md px-2.5 py-1 font-mono-num font-medium transition-colors ${
                    netWorthMonths === n
                      ? 'bg-[var(--surface)] text-[var(--text-primary)] shadow-[var(--shadow-sm)]'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  {n}M
                </button>
              ))}
            </div>
          </div>
        </div>

        {latestNw && hasNetWorthHistory && (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3 rounded-lg border border-[var(--border)] bg-[var(--surface-subtle)] p-3.5 text-xs">
            <div>
              <span className="text-[var(--text-muted)]">Assets</span>
              <p className="font-mono-num mt-0.5 text-base font-semibold text-[var(--positive)]">
                {formatMoney(latestNw.assets_minor, currency)}
              </p>
            </div>
            <div>
              <span className="text-[var(--text-muted)]">Liabilities</span>
              <p className="font-mono-num mt-0.5 text-base font-semibold text-[var(--danger)]">
                {formatMoney(latestNw.liabilities_minor, currency)}
              </p>
            </div>
            <div>
              <span className="text-[var(--text-muted)]">Net worth ({latestNw.label})</span>
              <p className="font-mono-num mt-0.5 text-base font-semibold text-[var(--text-primary)]">
                {formatMoney(latestNw.net_worth_minor, currency)}
              </p>
            </div>
          </div>
        )}

        {loading && !data ? (
          <SkeletonBox className="h-[260px] w-full" />
        ) : data && hasNetWorthHistory ? (
          <div className="h-[260px] w-full">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart
                data={data.net_worth_series}
                margin={{ top: 8, right: 16, left: 4, bottom: 0 }}
              >
                <CartesianGrid
                  stroke={chartColors.grid}
                  strokeDasharray="3 3"
                  vertical={false}
                />
                <XAxis
                  dataKey="label"
                  tick={{ fill: chartColors.axis, fontSize: 11 }}
                  axisLine={{ stroke: chartColors.grid }}
                  tickLine={false}
                />
                <YAxis
                  tick={{ fill: chartColors.axis, fontSize: 11, fontFamily: 'JetBrains Mono, monospace' }}
                  axisLine={false}
                  tickLine={false}
                  width={68}
                  tickFormatter={(val: number) =>
                    formatMoney(val, currency, { compact: true })
                  }
                />
                <ReferenceLine y={0} stroke={chartColors.zeroLine} strokeDasharray="4 4" />
                <Tooltip
                  content={({ active, payload, label }) => {
                    if (!active || !payload?.length) return null;
                    const pt = payload[0].payload as ReportsResponse['net_worth_series'][number];
                    return (
                      <div className="rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-3.5 py-2.5 text-xs shadow-[var(--shadow-modal)] space-y-1">
                        <p className="font-medium text-[var(--text-primary)]">{label}</p>
                        <p className="font-mono-num flex items-center justify-between gap-4">
                          <span className="text-[var(--text-secondary)]">Assets</span>
                          <span className="text-[var(--positive)] font-medium">
                            {formatMoney(pt.assets_minor, currency)}
                          </span>
                        </p>
                        <p className="font-mono-num flex items-center justify-between gap-4">
                          <span className="text-[var(--text-secondary)]">Liabilities</span>
                          <span className="text-[var(--danger)] font-medium">
                            {formatMoney(pt.liabilities_minor, currency)}
                          </span>
                        </p>
                        <p className="font-mono-num flex items-center justify-between gap-4 pt-1 border-t border-[var(--border)]">
                          <span className="text-[var(--text-secondary)]">Net worth</span>
                          <span className="text-[var(--text-primary)] font-semibold">
                            {formatMoney(pt.net_worth_minor, currency)}
                          </span>
                        </p>
                      </div>
                    );
                  }}
                />
                <Line
                  type="monotone"
                  dataKey="assets_minor"
                  stroke={chartColors.income}
                  strokeWidth={1.5}
                  strokeDasharray="4 3"
                  dot={false}
                />
                <Line
                  type="monotone"
                  dataKey="liabilities_minor"
                  stroke={chartColors.expense}
                  strokeWidth={1.5}
                  strokeDasharray="4 3"
                  dot={false}
                />
                <Line
                  type="monotone"
                  dataKey="net_worth_minor"
                  stroke={chartColors.line}
                  strokeWidth={2.25}
                  dot={{ r: 3, fill: chartColors.line, strokeWidth: 0 }}
                  activeDot={{ r: 5, fill: chartColors.income, strokeWidth: 0 }}
                />
              </LineChart>
            </ResponsiveContainer>
          </div>
        ) : (
          <EmptyState
            compact
            icon={Landmark}
            title="No balance history yet"
            description="Add accounts and transactions to plot Assets, Liabilities, and Net Worth over time."
          />
        )}
      </section>

      {/* Primary chart: 6-Month Income vs Expense Grouped Bar Chart */}
      <section className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-5 sm:p-6 shadow-[var(--shadow-sm)]">
        <div className="flex flex-wrap items-center justify-between gap-3 mb-5">
          <div>
            <h2 className="text-sm font-semibold text-[var(--text-primary)]">
              Income vs expense (6 months)
            </h2>
            <p className="text-xs text-[var(--text-muted)]">
              Transfers and owed shared shares excluded from both series
            </p>
          </div>
          <div className="flex items-center gap-4 text-xs text-[var(--text-secondary)]">
            <span className="inline-flex items-center gap-1.5">
              <span
                className="h-2.5 w-2.5 rounded-sm"
                style={{ backgroundColor: chartColors.income }}
              />
              <span>Income</span>
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span
                className="h-2.5 w-2.5 rounded-sm"
                style={{ backgroundColor: chartColors.expense }}
              />
              <span>Expense</span>
            </span>
          </div>
        </div>

        {loading && !data ? (
          <SkeletonBox className="h-[280px] w-full" />
        ) : data && hasSixMonthActivity ? (
          <div className="h-[290px] w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart
                data={data.six_month_series}
                margin={{ top: 8, right: 12, left: 4, bottom: 0 }}
                barGap={4}
              >
                <CartesianGrid
                  stroke={chartColors.grid}
                  strokeDasharray="3 3"
                  vertical={false}
                />
                <XAxis
                  dataKey="label"
                  tick={{ fill: chartColors.axis, fontSize: 12 }}
                  axisLine={{ stroke: chartColors.grid }}
                  tickLine={false}
                />
                <YAxis
                  tick={{ fill: chartColors.axis, fontSize: 11, fontFamily: 'JetBrains Mono, monospace' }}
                  axisLine={false}
                  tickLine={false}
                  width={68}
                  tickFormatter={(val: number) =>
                    formatMoney(val, currency, { compact: true })
                  }
                />
                <Tooltip
                  cursor={{ fill: isDark ? 'rgba(255,255,255,0.04)' : 'rgba(0,0,0,0.03)' }}
                  content={({ active, payload, label }) => {
                    if (!active || !payload?.length) return null;
                    const row = payload[0]
                      .payload as ReportsResponse['six_month_series'][number];
                    return (
                      <div className="rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-3.5 py-2.5 text-xs shadow-[var(--shadow-modal)] space-y-1">
                        <p className="font-medium text-[var(--text-primary)]">{label}</p>
                        <p className="font-mono-num flex items-center justify-between gap-4">
                          <span className="text-[var(--text-secondary)]">Income</span>
                          <span className="text-[var(--positive)] font-medium">
                            {formatMoney(row.income_minor, currency)}
                          </span>
                        </p>
                        <p className="font-mono-num flex items-center justify-between gap-4">
                          <span className="text-[var(--text-secondary)]">Expense</span>
                          <span className="text-[var(--danger)] font-medium">
                            {formatMoney(row.expense_minor, currency)}
                          </span>
                        </p>
                        <p className="font-mono-num flex items-center justify-between gap-4 pt-1 border-t border-[var(--border)]">
                          <span className="text-[var(--text-secondary)]">Net</span>
                          <span className="text-[var(--text-primary)] font-medium">
                            {formatMoney(row.net_cash_flow_minor, currency, { showPlus: true })}
                          </span>
                        </p>
                      </div>
                    );
                  }}
                />
                <Bar
                  dataKey="income_minor"
                  name="Income"
                  fill={chartColors.income}
                  radius={[4, 4, 0, 0]}
                  maxBarSize={28}
                />
                <Bar
                  dataKey="expense_minor"
                  name="Expense"
                  fill={chartColors.expense}
                  radius={[4, 4, 0, 0]}
                  maxBarSize={28}
                />
              </BarChart>
            </ResponsiveContainer>
          </div>
        ) : (
          <EmptyState
            compact
            icon={BarChart3}
            title="No income or expense history in this 6-month range"
            description="Record transactions or select a month with activity to compare monthly totals."
          />
        )}
      </section>

      {/* Secondary row: Net Cash Flow Line Chart + Top 5 Merchants */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Net Cash Flow over time */}
        <section className="lg:col-span-7 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-5 sm:p-6 shadow-[var(--shadow-sm)]">
          <div className="mb-4">
            <h2 className="text-sm font-semibold text-[var(--text-primary)]">
              Net cash flow over time
            </h2>
            <p className="text-xs text-[var(--text-muted)]">
              Monthly income minus monthly expenses
            </p>
          </div>

          {loading && !data ? (
            <SkeletonBox className="h-[240px] w-full" />
          ) : data && hasSixMonthActivity ? (
            <div className="h-[240px] w-full">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart
                  data={data.six_month_series}
                  margin={{ top: 8, right: 16, left: 4, bottom: 0 }}
                >
                  <CartesianGrid
                    stroke={chartColors.grid}
                    strokeDasharray="3 3"
                    vertical={false}
                  />
                  <XAxis
                    dataKey="label"
                    tick={{ fill: chartColors.axis, fontSize: 12 }}
                    axisLine={{ stroke: chartColors.grid }}
                    tickLine={false}
                  />
                  <YAxis
                    tick={{ fill: chartColors.axis, fontSize: 11, fontFamily: 'JetBrains Mono, monospace' }}
                    axisLine={false}
                    tickLine={false}
                    width={68}
                    tickFormatter={(val: number) =>
                      formatMoney(val, currency, { compact: true })
                    }
                  />
                  <ReferenceLine y={0} stroke={chartColors.zeroLine} strokeDasharray="4 4" />
                  <Tooltip
                    content={({ active, payload, label }) => {
                      if (!active || !payload?.length) return null;
                      const row = payload[0]
                        .payload as ReportsResponse['six_month_series'][number];
                      return (
                        <div className="rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-3 py-2 text-xs shadow-[var(--shadow-modal)]">
                          <p className="font-medium text-[var(--text-primary)]">{label}</p>
                          <p
                            className={`font-mono-num mt-0.5 font-medium ${
                              row.net_cash_flow_minor >= 0
                                ? 'text-[var(--positive)]'
                                : 'text-[var(--danger)]'
                            }`}
                          >
                            {formatMoney(row.net_cash_flow_minor, currency, {
                              showPlus: true,
                            })}
                          </p>
                        </div>
                      );
                    }}
                  />
                  <Line
                    type="monotone"
                    dataKey="net_cash_flow_minor"
                    stroke={chartColors.line}
                    strokeWidth={2}
                    dot={{ r: 3.5, fill: chartColors.line, strokeWidth: 0 }}
                    activeDot={{ r: 5, fill: chartColors.income, strokeWidth: 0 }}
                  />
                </LineChart>
              </ResponsiveContainer>
            </div>
          ) : (
            <EmptyState
              compact
              icon={TrendingUp}
              title="No cash flow trajectory yet"
              description="Net cash flow plots automatically once transactions exist in this window."
            />
          )}
        </section>

        {/* Top 5 Merchants */}
        <section className="lg:col-span-5 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-5 sm:p-6 shadow-[var(--shadow-sm)] flex flex-col">
          <div className="mb-4">
            <h2 className="text-sm font-semibold text-[var(--text-primary)]">
              Top 5 merchants by spend
            </h2>
            <p className="text-xs text-[var(--text-muted)]">{periodLabel}</p>
          </div>

          {loading && !data ? (
            <div className="space-y-3">
              {[0, 1, 2, 3, 4].map((i) => (
                <SkeletonBox key={i} className="h-10 w-full" />
              ))}
            </div>
          ) : data && data.top_merchants.length > 0 ? (
            <div className="space-y-3.5">
              {data.top_merchants.map((m, idx) => (
                <div key={m.merchant} className="space-y-1.5">
                  <div className="flex items-center justify-between gap-3 text-sm">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <span className="font-mono-num w-4 text-xs text-[var(--text-muted)]">
                        {idx + 1}
                      </span>
                      <span className="truncate font-medium text-[var(--text-primary)]">
                        {m.merchant}
                      </span>
                      <span className="font-mono-num text-xs text-[var(--text-muted)]">
                        ({m.transaction_count})
                      </span>
                    </div>
                    <span className="font-mono-num text-sm font-medium text-[var(--text-primary)] shrink-0">
                      {formatMoney(m.amount_minor, currency)}
                    </span>
                  </div>
                  <div className="flex items-center gap-2 pl-6">
                    <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-[var(--surface-subtle)]">
                      <div
                        className="h-full rounded-full bg-[var(--text-primary)]/70"
                        style={{ width: `${Math.min(100, Math.max(4, m.share_pct))}%` }}
                      />
                    </div>
                    <span className="font-mono-num w-11 text-right text-[11px] text-[var(--text-muted)]">
                      {m.share_pct.toFixed(1)}%
                    </span>
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className="flex-1 flex items-center justify-center">
              <EmptyState
                compact
                icon={Store}
                title="No merchant spend recorded"
                description={`No expense entries found in ${periodLabel}.`}
              />
            </div>
          )}
        </section>
      </div>

      {/* Category Breakdown Table: This Month vs Last Month */}
      <section className="rounded-xl border border-[var(--border)] bg-[var(--surface)] shadow-[var(--shadow-sm)] overflow-hidden">
        <div className="border-b border-[var(--border)] px-5 py-4">
          <h2 className="text-sm font-semibold text-[var(--text-primary)]">
            Category breakdown
          </h2>
          <p className="text-xs text-[var(--text-muted)]">
            {periodLabel} compared with{' '}
            {data ? formatPeriodShort(data.previous_month) : 'previous period'}
          </p>
        </div>

        {loading && !data ? (
          <TableSkeleton rows={6} />
        ) : data && data.category_comparison.length > 0 ? (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[600px] text-left text-sm border-collapse">
              <thead>
                <tr className="border-b border-[var(--border)] bg-[var(--surface-subtle)] text-xs font-medium text-[var(--text-secondary)]">
                  <th className="px-5 py-3">Category</th>
                  <th className="px-5 py-3 text-right">{formatPeriodShort(data.month)}</th>
                  <th className="px-5 py-3 text-right">
                    {formatPeriodShort(data.previous_month)}
                  </th>
                  <th className="px-5 py-3 text-right">Delta</th>
                  <th className="px-5 py-3 text-right">Change</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border)]">
                {data.category_comparison.map((row) => {
                  const deltaTone =
                    row.delta_minor === 0
                      ? 'text-[var(--text-muted)]'
                      : row.delta_minor > 0
                        ? 'text-[var(--danger)]'
                        : 'text-[var(--positive)]';
                  return (
                    <tr
                      key={row.category_id ?? 'uncategorized'}
                      onClick={() => handleCategoryDrilldown(row.category_id)}
                      className="cursor-pointer transition-colors hover:bg-[var(--surface-hover)]/65"
                    >
                      <td className="px-5 py-3">
                        <div className="flex items-center gap-2.5">
                          <span
                            className="h-2.5 w-2.5 rounded-full shrink-0"
                            style={{ backgroundColor: row.category_color }}
                          />
                          <span className="font-medium text-[var(--text-primary)]">
                            {row.category_name}
                          </span>
                        </div>
                      </td>
                      <td className="px-5 py-3 text-right font-mono-num font-medium text-[var(--text-primary)]">
                        {formatMoney(row.this_month_minor, currency)}
                      </td>
                      <td className="px-5 py-3 text-right font-mono-num text-[var(--text-secondary)]">
                        {formatMoney(row.last_month_minor, currency)}
                      </td>
                      <td
                        className={`px-5 py-3 text-right font-mono-num font-medium ${deltaTone}`}
                      >
                        {formatMoney(row.delta_minor, currency, { showPlus: true })}
                      </td>
                      <td
                        className={`px-5 py-3 text-right font-mono-num text-xs font-medium ${deltaTone}`}
                      >
                        {row.delta_pct === null
                          ? row.this_month_minor > 0
                            ? 'New'
                            : '—'
                          : `${row.delta_pct > 0 ? '+' : ''}${row.delta_pct.toFixed(1)}%`}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <EmptyState
            compact
            icon={BarChart3}
            title="No expense categories to compare"
            description="Create categories and record expenses to track month-over-month deltas."
          />
        )}
      </section>
    </div>
  );
}
