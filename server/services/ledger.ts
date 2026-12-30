import type { DB } from '../db/database.js';
import type {
  AccountWithBalance,
  Budget,
  BudgetStatus,
  BudgetsResponse,
  CategoryWithUsage,
  DashboardResponse,
  ImportBatch,
  PaginatedTransactions,
  ReportsResponse,
  SupportedCurrency,
  TransactionDetail,
  UserDataExport,
} from '../../shared/types.js';
import {
  formatMonthLabel,
  getMonthBounds,
  getRecentMonths,
  shiftMonth,
} from '../../shared/dates.js';
import { DEFAULT_CURRENCY, percentChangeMinor, percentOfMinor } from '../../shared/money.js';

interface RawAccountBalanceRow {
  id: string;
  name: string;
  type: 'cash' | 'bank' | 'card' | 'savings';
  currency: string;
  initial_balance_minor: number;
  is_archived: number;
  created_at: string;
  tx_delta_minor: number;
  transaction_count: number;
}

export async function getPrimaryCurrency(db: DB, userId: string): Promise<SupportedCurrency> {
  const row = await db.queryOne<{ currency: string }>(
    'SELECT currency FROM user_settings WHERE user_id = ?',
    [userId]
  );
  if (row?.currency) {
    return row.currency as SupportedCurrency;
  }

  const accRow = await db.queryOne<{ currency: string }>(
    'SELECT currency FROM accounts WHERE user_id = ? AND is_archived = 0 ORDER BY created_at ASC LIMIT 1',
    [userId]
  );
  return (accRow?.currency as SupportedCurrency | undefined) ?? DEFAULT_CURRENCY;
}

/**
 * Calculates live balance per account strictly in integer minor units for one user:
 * initial_balance + income - expense(non-refund) + expense(refund) + transfer(in) - transfer(out)
 */
export async function getAccountsWithBalances(
  db: DB,
  userId: string,
  includeArchived = true
): Promise<AccountWithBalance[]> {
  const archivedFilter = includeArchived ? '' : 'AND a.is_archived = 0';
  const rows = await db.query<RawAccountBalanceRow>(
    `SELECT
      a.id,
      a.name,
      a.type,
      a.currency,
      a.initial_balance_minor,
      a.is_archived,
      a.created_at,
      COALESCE(SUM(
        CASE
          WHEN t.type = 'income' THEN t.amount_minor
          WHEN t.type = 'expense' AND t.is_refund = 0 THEN -t.amount_minor
          WHEN t.type = 'expense' AND t.is_refund = 1 THEN t.amount_minor
          WHEN t.type = 'transfer' AND t.transfer_direction = 'in' THEN t.amount_minor
          WHEN t.type = 'transfer' AND t.transfer_direction = 'out' THEN -t.amount_minor
          ELSE 0
        END
      ), 0) AS tx_delta_minor,
      COUNT(t.id) AS transaction_count
    FROM accounts a
    LEFT JOIN transactions t ON t.account_id = a.id AND t.user_id = a.user_id
    WHERE a.user_id = ? ${archivedFilter}
    GROUP BY a.id, a.name, a.type, a.currency, a.initial_balance_minor, a.is_archived, a.created_at
    ORDER BY a.is_archived ASC, a.created_at ASC`,
    [userId]
  );

  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    type: r.type,
    currency: r.currency,
    initial_balance_minor: Number(r.initial_balance_minor),
    is_archived: Number(r.is_archived) === 1,
    created_at: r.created_at,
    live_balance_minor: Number(r.initial_balance_minor) + Number(r.tx_delta_minor),
    transaction_count: Number(r.transaction_count),
  }));
}

export async function getTotalNetBalance(
  db: DB,
  userId: string,
  asOfDate?: string
): Promise<number> {
  const baseRow = await db.queryOne<{ total: number }>(
    'SELECT COALESCE(SUM(initial_balance_minor), 0) AS total FROM accounts WHERE user_id = ? AND is_archived = 0',
    [userId]
  );

  const txQuery = asOfDate
    ? `
      SELECT COALESCE(SUM(
        CASE
          WHEN t.type = 'income' THEN t.amount_minor
          WHEN t.type = 'expense' AND t.is_refund = 0 THEN -t.amount_minor
          WHEN t.type = 'expense' AND t.is_refund = 1 THEN t.amount_minor
          WHEN t.type = 'transfer' AND t.transfer_direction = 'in' THEN t.amount_minor
          WHEN t.type = 'transfer' AND t.transfer_direction = 'out' THEN -t.amount_minor
          ELSE 0
        END
      ), 0) AS delta
      FROM transactions t
      INNER JOIN accounts a ON a.id = t.account_id AND a.user_id = t.user_id
      WHERE t.user_id = ? AND a.is_archived = 0 AND t.date <= ?
    `
    : `
      SELECT COALESCE(SUM(
        CASE
          WHEN t.type = 'income' THEN t.amount_minor
          WHEN t.type = 'expense' AND t.is_refund = 0 THEN -t.amount_minor
          WHEN t.type = 'expense' AND t.is_refund = 1 THEN t.amount_minor
          WHEN t.type = 'transfer' AND t.transfer_direction = 'in' THEN t.amount_minor
          WHEN t.type = 'transfer' AND t.transfer_direction = 'out' THEN -t.amount_minor
          ELSE 0
        END
      ), 0) AS delta
      FROM transactions t
      INNER JOIN accounts a ON a.id = t.account_id AND a.user_id = t.user_id
      WHERE t.user_id = ? AND a.is_archived = 0
    `;

  const deltaRow = await db.queryOne<{ delta: number }>(
    txQuery,
    asOfDate ? [userId, asOfDate] : [userId]
  );

  return Number(baseRow?.total ?? 0) + Number(deltaRow?.delta ?? 0);
}

export async function getMonthTotals(
  db: DB,
  userId: string,
  monthStr: string
): Promise<{ income_minor: number; expense_minor: number; net_cash_flow_minor: number }> {
  const { start, end } = getMonthBounds(monthStr);
  const row = await db.queryOne<{ income_minor: number; expense_minor: number }>(
    `SELECT
      COALESCE(SUM(CASE WHEN type = 'income' THEN amount_minor ELSE 0 END), 0) AS income_minor,
      COALESCE(SUM(
        CASE
          WHEN type = 'expense' AND is_refund = 0 THEN amount_minor
          WHEN type = 'expense' AND is_refund = 1 THEN -amount_minor
          ELSE 0
        END
      ), 0) AS expense_minor
    FROM transactions
    WHERE user_id = ? AND date >= ? AND date <= ? AND type != 'transfer'`,
    [userId, start, end]
  );

  const income_minor = Number(row?.income_minor ?? 0);
  const expense_minor = Number(row?.expense_minor ?? 0);
  return {
    income_minor,
    expense_minor,
    net_cash_flow_minor: income_minor - expense_minor,
  };
}

export async function getCategoriesWithUsage(
  db: DB,
  userId: string
): Promise<CategoryWithUsage[]> {
  const rows = await db.query<{
    id: string;
    name: string;
    type: 'income' | 'expense';
    color: string;
    icon: string;
    transaction_count: number;
    budget_count: number;
  }>(
    `SELECT
      c.id,
      c.name,
      c.type,
      c.color,
      c.icon,
      (SELECT COUNT(*) FROM transactions t WHERE t.category_id = c.id AND t.user_id = c.user_id) AS transaction_count,
      (SELECT COUNT(*) FROM budgets b WHERE b.category_id = c.id AND b.user_id = c.user_id) AS budget_count
    FROM categories c
    WHERE c.user_id = ?
    ORDER BY c.type ASC, c.name ASC`,
    [userId]
  );

  return rows.map((r) => ({
    ...r,
    transaction_count: Number(r.transaction_count),
    budget_count: Number(r.budget_count),
  }));
}

interface RawTxDetailRow {
  id: string;
  account_id: string;
  category_id: string | null;
  type: 'income' | 'expense' | 'transfer';
  amount_minor: number;
  date: string;
  merchant: string;
  note: string;
  transfer_group_id: string | null;
  transfer_direction: 'out' | 'in' | null;
  is_refund: number;
  import_batch_id: string | null;
  created_at: string;
  account_name: string;
  account_currency: string;
  category_name: string | null;
  category_color: string | null;
  category_icon: string | null;
  counterpart_account_id: string | null;
  counterpart_account_name: string | null;
}

function mapTxDetailRow(r: RawTxDetailRow): TransactionDetail {
  return {
    id: r.id,
    account_id: r.account_id,
    category_id: r.category_id,
    type: r.type,
    amount_minor: Number(r.amount_minor),
    date: r.date,
    merchant: r.merchant,
    note: r.note,
    transfer_group_id: r.transfer_group_id,
    transfer_direction: r.transfer_direction,
    is_refund: Number(r.is_refund) === 1,
    import_batch_id: r.import_batch_id,
    created_at: r.created_at,
    account_name: r.account_name,
    account_currency: r.account_currency,
    category_name: r.category_name,
    category_color: r.category_color,
    category_icon: r.category_icon,
    counterpart_account_id: r.counterpart_account_id,
    counterpart_account_name: r.counterpart_account_name,
  };
}

const TX_DETAIL_SELECT = `
  SELECT
    t.id,
    t.account_id,
    t.category_id,
    t.type,
    t.amount_minor,
    t.date,
    t.merchant,
    t.note,
    t.transfer_group_id,
    t.transfer_direction,
    t.is_refund,
    t.import_batch_id,
    t.created_at,
    a.name AS account_name,
    a.currency AS account_currency,
    c.name AS category_name,
    c.color AS category_color,
    c.icon AS category_icon,
    peer.account_id AS counterpart_account_id,
    pa.name AS counterpart_account_name
  FROM transactions t
  INNER JOIN accounts a ON a.id = t.account_id AND a.user_id = t.user_id
  LEFT JOIN categories c ON c.id = t.category_id AND c.user_id = t.user_id
  LEFT JOIN transactions peer
    ON t.transfer_group_id IS NOT NULL
    AND peer.transfer_group_id = t.transfer_group_id
    AND peer.user_id = t.user_id
    AND peer.id != t.id
  LEFT JOIN accounts pa ON pa.id = peer.account_id AND pa.user_id = t.user_id
`;

export interface TransactionQueryFilters {
  search?: string;
  accountId?: string;
  categoryId?: string;
  type?: 'income' | 'expense' | 'transfer';
  from?: string;
  to?: string;
  page?: number;
  pageSize?: number;
}

export async function queryTransactions(
  db: DB,
  userId: string,
  filters: TransactionQueryFilters
): Promise<PaginatedTransactions> {
  const conditions: string[] = ['t.user_id = ?'];
  const params: (string | number)[] = [userId];

  if (filters.search && filters.search.trim()) {
    const pattern = `%${filters.search.trim().toLowerCase()}%`;
    conditions.push('(LOWER(t.merchant) LIKE ? OR LOWER(t.note) LIKE ?)');
    params.push(pattern, pattern);
  }
  if (filters.accountId) {
    conditions.push('t.account_id = ?');
    params.push(filters.accountId);
  }
  if (filters.categoryId) {
    if (filters.categoryId === 'uncategorized') {
      conditions.push("t.category_id IS NULL AND t.type != 'transfer'");
    } else {
      conditions.push('t.category_id = ?');
      params.push(filters.categoryId);
    }
  }
  if (filters.type) {
    conditions.push('t.type = ?');
    params.push(filters.type);
  }
  if (filters.from) {
    conditions.push('t.date >= ?');
    params.push(filters.from);
  }
  if (filters.to) {
    conditions.push('t.date <= ?');
    params.push(filters.to);
  }

  const whereSql = `WHERE ${conditions.join(' AND ')}`;
  const countRow = await db.queryOne<{ total: number }>(
    `SELECT COUNT(*) AS total FROM transactions t ${whereSql}`,
    params
  );
  const total = Number(countRow?.total ?? 0);

  const pageSize = Math.min(Math.max(filters.pageSize ?? 20, 1), 1000);
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const page = Math.min(Math.max(filters.page ?? 1, 1), totalPages);
  const offset = (page - 1) * pageSize;

  const rows = await db.query<RawTxDetailRow>(
    `${TX_DETAIL_SELECT}
     ${whereSql}
     ORDER BY t.date DESC, t.created_at DESC, t.id DESC
     LIMIT ? OFFSET ?`,
    [...params, pageSize, offset]
  );

  return {
    items: rows.map(mapTxDetailRow),
    total,
    page,
    pageSize,
    totalPages,
  };
}

export async function getTransactionById(
  db: DB,
  userId: string,
  id: string
): Promise<TransactionDetail | null> {
  const row = await db.queryOne<RawTxDetailRow>(
    `${TX_DETAIL_SELECT} WHERE t.id = ? AND t.user_id = ?`,
    [id, userId]
  );
  return row ? mapTxDetailRow(row) : null;
}

export async function getCategoryMonthSpent(
  db: DB,
  userId: string,
  categoryId: string,
  monthStr: string
): Promise<number> {
  const { start, end } = getMonthBounds(monthStr);
  const row = await db.queryOne<{ spent: number }>(
    `SELECT COALESCE(SUM(
      CASE
        WHEN is_refund = 0 THEN amount_minor
        ELSE -amount_minor
      END
    ), 0) AS spent
    FROM transactions
    WHERE user_id = ?
      AND type = 'expense'
      AND category_id = ?
      AND date >= ?
      AND date <= ?`,
    [userId, categoryId, start, end]
  );
  return Number(row?.spent ?? 0);
}

async function computeRolloverMinor(
  db: DB,
  userId: string,
  categoryId: string,
  monthStr: string,
  depth = 0
): Promise<number> {
  if (depth >= 6) return 0;
  const prevMonth = shiftMonth(monthStr, -1);
  const prevBudget = await db.queryOne<{ limit_minor: number; rollover_enabled: number }>(
    'SELECT limit_minor, rollover_enabled FROM budgets WHERE user_id = ? AND category_id = ? AND month = ?',
    [userId, categoryId, prevMonth]
  );

  if (!prevBudget) return 0;

  const prevRollover =
    Number(prevBudget.rollover_enabled) === 1
      ? await computeRolloverMinor(db, userId, categoryId, prevMonth, depth + 1)
      : 0;
  const prevEffective = Number(prevBudget.limit_minor) + prevRollover;
  const prevSpent = Math.max(0, await getCategoryMonthSpent(db, userId, categoryId, prevMonth));
  return Math.max(0, prevEffective - prevSpent);
}

export async function getBudgetsForMonth(
  db: DB,
  userId: string,
  monthStr: string
): Promise<BudgetsResponse> {
  const { start, end } = getMonthBounds(monthStr);
  const expenseCategories = await db.query<{
    id: string;
    name: string;
    color: string;
    icon: string;
  }>(
    "SELECT id, name, color, icon FROM categories WHERE user_id = ? AND type = 'expense' ORDER BY name ASC",
    [userId]
  );

  const budgetRows = await db.query<{
    id: string;
    category_id: string;
    limit_minor: number;
    rollover_enabled: number;
  }>(
    'SELECT id, category_id, limit_minor, rollover_enabled FROM budgets WHERE user_id = ? AND month = ?',
    [userId, monthStr]
  );
  const budgetMap = new Map(budgetRows.map((b) => [b.category_id, b]));

  const spentRows = await db.query<{ category_id: string | null; spent_minor: number }>(
    `SELECT
      category_id,
      COALESCE(SUM(CASE WHEN is_refund = 0 THEN amount_minor ELSE -amount_minor END), 0) AS spent_minor
    FROM transactions
    WHERE user_id = ? AND type = 'expense' AND date >= ? AND date <= ?
    GROUP BY category_id`,
    [userId, start, end]
  );

  const spentMap = new Map<string, number>();
  let totalSpentAll = 0;
  for (const row of spentRows) {
    const val = Number(row.spent_minor);
    totalSpentAll += val;
    if (row.category_id) {
      spentMap.set(row.category_id, val);
    }
  }

  let totalBudgeted = 0;
  let totalRollover = 0;
  let totalEffectiveBudget = 0;
  let totalSpentBudgeted = 0;
  let categoriesOverBudget = 0;
  let categoriesWarning = 0;

  const items: BudgetStatus[] = [];
  for (const cat of expenseCategories) {
    const b = budgetMap.get(cat.id);
    const spent_minor = spentMap.get(cat.id) ?? 0;

    if (!b) {
      items.push({
        budget_id: null,
        category_id: cat.id,
        category_name: cat.name,
        category_color: cat.color,
        category_icon: cat.icon,
        month: monthStr,
        limit_minor: 0,
        rollover_enabled: false,
        rollover_minor: 0,
        effective_limit_minor: 0,
        spent_minor,
        remaining_minor: -spent_minor,
        percent_used: 0,
        status: 'unset',
        has_budget: false,
      });
      continue;
    }

    const limit_minor = Number(b.limit_minor);
    const rollover_enabled = Number(b.rollover_enabled) === 1;
    const rollover_minor = rollover_enabled
      ? await computeRolloverMinor(db, userId, cat.id, monthStr)
      : 0;
    const effective_limit_minor = limit_minor + rollover_minor;
    const remaining_minor = effective_limit_minor - spent_minor;
    const percent_used =
      effective_limit_minor > 0
        ? percentOfMinor(Math.max(0, spent_minor), effective_limit_minor)
        : spent_minor > 0
          ? 100
          : 0;

    let status: BudgetStatus['status'] = 'ok';
    if (percent_used >= 100) {
      status = 'over';
      categoriesOverBudget += 1;
    } else if (percent_used >= 80) {
      status = 'warning';
      categoriesWarning += 1;
    }

    totalBudgeted += limit_minor;
    totalRollover += rollover_minor;
    totalEffectiveBudget += effective_limit_minor;
    totalSpentBudgeted += spent_minor;

    items.push({
      budget_id: b.id,
      category_id: cat.id,
      category_name: cat.name,
      category_color: cat.color,
      category_icon: cat.icon,
      month: monthStr,
      limit_minor,
      rollover_enabled,
      rollover_minor,
      effective_limit_minor,
      spent_minor,
      remaining_minor,
      percent_used,
      status,
      has_budget: true,
    });
  }

  return {
    month: monthStr,
    currency: await getPrimaryCurrency(db, userId),
    summary: {
      total_budgeted_minor: totalBudgeted,
      total_rollover_minor: totalRollover,
      total_effective_budget_minor: totalEffectiveBudget,
      total_spent_budgeted_minor: totalSpentBudgeted,
      total_spent_all_minor: totalSpentAll,
      total_remaining_minor: totalEffectiveBudget - totalSpentBudgeted,
      categories_over_budget: categoriesOverBudget,
      categories_warning: categoriesWarning,
    },
    items,
  };
}

export async function getDashboardData(
  db: DB,
  userId: string,
  monthStr: string
): Promise<DashboardResponse> {
  const prevMonth = shiftMonth(monthStr, -1);
  const { start, end } = getMonthBounds(monthStr);
  const { end: prevEnd } = getMonthBounds(prevMonth);

  const [curTotals, prevTotals, totalNetBalance, prevNetBalance, currency] = await Promise.all([
    getMonthTotals(db, userId, monthStr),
    getMonthTotals(db, userId, prevMonth),
    getTotalNetBalance(db, userId, end),
    getTotalNetBalance(db, userId, prevEnd),
    getPrimaryCurrency(db, userId),
  ]);

  const catSpendRows = await db.query<{
    category_id: string | null;
    category_name: string;
    category_color: string;
    category_icon: string;
    amount_minor: number;
    transaction_count: number;
  }>(
    `SELECT
      t.category_id,
      COALESCE(c.name, 'Uncategorized') AS category_name,
      COALESCE(c.color, '#71717a') AS category_color,
      COALESCE(c.icon, 'tag') AS category_icon,
      COALESCE(SUM(CASE WHEN t.is_refund = 0 THEN t.amount_minor ELSE -t.amount_minor END), 0) AS amount_minor,
      COUNT(t.id) AS transaction_count
    FROM transactions t
    LEFT JOIN categories c ON c.id = t.category_id AND c.user_id = t.user_id
    WHERE t.user_id = ? AND t.type = 'expense' AND t.date >= ? AND t.date <= ?
    GROUP BY t.category_id, c.name, c.color, c.icon
    ORDER BY amount_minor DESC`,
    [userId, start, end]
  );

  const positiveSlices = catSpendRows
    .map((r) => ({
      ...r,
      amount_minor: Number(r.amount_minor),
      transaction_count: Number(r.transaction_count),
    }))
    .filter((r) => r.amount_minor > 0);

  const sliceTotal = positiveSlices.reduce((acc, r) => acc + r.amount_minor, 0);

  const spending_by_category = positiveSlices.map((r) => ({
    ...r,
    share_pct: percentOfMinor(r.amount_minor, sliceTotal),
  }));

  const recentRows = await db.query<RawTxDetailRow>(
    `${TX_DETAIL_SELECT}
     WHERE t.user_id = ? AND t.date >= ? AND t.date <= ?
     ORDER BY t.date DESC, t.created_at DESC, t.id DESC
     LIMIT 5`,
    [userId, start, end]
  );

  const budgets = await getBudgetsForMonth(db, userId, monthStr);
  const budget_alerts = budgets.items
    .filter((b) => b.has_budget && b.percent_used >= 80)
    .sort((a, b) => b.percent_used - a.percent_used);

  return {
    month: monthStr,
    previous_month: prevMonth,
    currency,
    kpis: {
      total_net_balance_minor: totalNetBalance,
      previous_net_balance_minor: prevNetBalance,
      net_balance_change_pct: percentChangeMinor(totalNetBalance, prevNetBalance),
      monthly_income_minor: curTotals.income_minor,
      previous_income_minor: prevTotals.income_minor,
      income_change_pct: percentChangeMinor(curTotals.income_minor, prevTotals.income_minor),
      monthly_expense_minor: curTotals.expense_minor,
      previous_expense_minor: prevTotals.expense_minor,
      expense_change_pct: percentChangeMinor(curTotals.expense_minor, prevTotals.expense_minor),
      net_cash_flow_minor: curTotals.net_cash_flow_minor,
      previous_net_cash_flow_minor: prevTotals.net_cash_flow_minor,
      net_cash_flow_change_pct: percentChangeMinor(
        curTotals.net_cash_flow_minor,
        prevTotals.net_cash_flow_minor
      ),
    },
    spending_by_category,
    recent_transactions: recentRows.map(mapTxDetailRow),
    budget_alerts,
  };
}

export async function getReportsData(
  db: DB,
  userId: string,
  anchorMonthStr: string
): Promise<ReportsResponse> {
  const prevMonth = shiftMonth(anchorMonthStr, -1);
  const months = getRecentMonths(anchorMonthStr, 6);

  const six_month_series = await Promise.all(
    months.map(async (m) => {
      const totals = await getMonthTotals(db, userId, m);
      return {
        month: m,
        label: formatMonthLabel(m, true),
        income_minor: totals.income_minor,
        expense_minor: totals.expense_minor,
        net_cash_flow_minor: totals.net_cash_flow_minor,
      };
    })
  );

  const { start: curStart, end: curEnd } = getMonthBounds(anchorMonthStr);
  const { start: prevStart, end: prevEnd } = getMonthBounds(prevMonth);

  const merchantRows = await db.query<{
    merchant: string;
    amount_minor: number;
    transaction_count: number;
  }>(
    `SELECT
      MIN(CASE WHEN TRIM(merchant) = '' THEN 'Unnamed merchant' ELSE TRIM(merchant) END) AS merchant,
      COALESCE(SUM(CASE WHEN is_refund = 0 THEN amount_minor ELSE -amount_minor END), 0) AS amount_minor,
      COUNT(id) AS transaction_count
    FROM transactions
    WHERE user_id = ? AND type = 'expense' AND date >= ? AND date <= ?
    GROUP BY LOWER(TRIM(merchant))
    HAVING amount_minor > 0
    ORDER BY amount_minor DESC
    LIMIT 5`,
    [userId, curStart, curEnd]
  );

  const curExpenseTotal = (await getMonthTotals(db, userId, anchorMonthStr)).expense_minor;
  const top_merchants = merchantRows.map((m) => ({
    merchant: m.merchant,
    amount_minor: Number(m.amount_minor),
    transaction_count: Number(m.transaction_count),
    share_pct: percentOfMinor(Number(m.amount_minor), Math.max(curExpenseTotal, 0)),
  }));

  const expenseCats = await db.query<{ id: string; name: string; color: string; icon: string }>(
    "SELECT id, name, color, icon FROM categories WHERE user_id = ? AND type = 'expense' ORDER BY name ASC",
    [userId]
  );

  const fetchCatMap = async (s: string, e: string) => {
    const rows = await db.query<{ category_id: string | null; total: number }>(
      `SELECT
        category_id,
        COALESCE(SUM(CASE WHEN is_refund = 0 THEN amount_minor ELSE -amount_minor END), 0) AS total
      FROM transactions
      WHERE user_id = ? AND type = 'expense' AND date >= ? AND date <= ?
      GROUP BY category_id`,
      [userId, s, e]
    );
    const map = new Map<string | null, number>();
    for (const r of rows) {
      map.set(r.category_id, Number(r.total));
    }
    return map;
  };

  const [thisMap, lastMap, currency] = await Promise.all([
    fetchCatMap(curStart, curEnd),
    fetchCatMap(prevStart, prevEnd),
    getPrimaryCurrency(db, userId),
  ]);

  const category_comparison: ReportsResponse['category_comparison'] = expenseCats.map((cat) => {
    const thisVal = thisMap.get(cat.id) ?? 0;
    const lastVal = lastMap.get(cat.id) ?? 0;
    return {
      category_id: cat.id,
      category_name: cat.name,
      category_color: cat.color,
      category_icon: cat.icon,
      this_month_minor: thisVal,
      last_month_minor: lastVal,
      delta_minor: thisVal - lastVal,
      delta_pct: percentChangeMinor(thisVal, lastVal),
    };
  });

  const uncatThis = thisMap.get(null) ?? 0;
  const uncatLast = lastMap.get(null) ?? 0;
  if (uncatThis !== 0 || uncatLast !== 0) {
    category_comparison.push({
      category_id: null,
      category_name: 'Uncategorized',
      category_color: '#71717a',
      category_icon: 'tag',
      this_month_minor: uncatThis,
      last_month_minor: uncatLast,
      delta_minor: uncatThis - uncatLast,
      delta_pct: percentChangeMinor(uncatThis, uncatLast),
    });
  }

  category_comparison.sort(
    (a, b) =>
      b.this_month_minor - a.this_month_minor || b.last_month_minor - a.last_month_minor
  );

  return {
    month: anchorMonthStr,
    previous_month: prevMonth,
    currency,
    six_month_series,
    top_merchants,
    category_comparison,
  };
}

/**
 * Exports strictly the authenticated user's own personal finance data.
 * Never includes credentials, sessions, recovery codes, or other users' rows.
 */
export async function exportUserData(db: DB, userId: string): Promise<UserDataExport> {
  const userRow = await db.queryOne<{ id: string; username: string; created_at: string }>(
    'SELECT id, username, created_at FROM users WHERE id = ?',
    [userId]
  );
  if (!userRow) {
    throw new Error('User not found');
  }

  const [currency, accounts, categories, budgetRows, txRows, batchRows] = await Promise.all([
    getPrimaryCurrency(db, userId),
    getAccountsWithBalances(db, userId, true),
    getCategoriesWithUsage(db, userId),
    db.query<{
      id: string;
      category_id: string;
      month: string;
      limit_minor: number;
      rollover_enabled: number;
    }>(
      'SELECT id, category_id, month, limit_minor, rollover_enabled FROM budgets WHERE user_id = ? ORDER BY month DESC',
      [userId]
    ),
    db.query<RawTxDetailRow>(
      `${TX_DETAIL_SELECT}
       WHERE t.user_id = ?
       ORDER BY t.date DESC, t.created_at DESC, t.id DESC`,
      [userId]
    ),
    db.query<ImportBatch>(
      `SELECT b.id, b.account_id, a.name AS account_name, b.filename, b.imported_count, b.skipped_count, b.error_count, b.created_at
       FROM import_batches b
       LEFT JOIN accounts a ON a.id = b.account_id AND a.user_id = b.user_id
       WHERE b.user_id = ?
       ORDER BY b.created_at DESC`,
      [userId]
    ),
  ]);

  const budgets: Budget[] = budgetRows.map((b) => ({
    id: b.id,
    category_id: b.category_id,
    month: b.month,
    limit_minor: Number(b.limit_minor),
    rollover_enabled: Number(b.rollover_enabled) === 1,
  }));

  return {
    exported_at: new Date().toISOString(),
    user: userRow,
    settings: { currency },
    accounts,
    categories,
    budgets,
    transactions: txRows.map(mapTxDetailRow),
    import_batches: batchRows.map((b) => ({
      ...b,
      imported_count: Number(b.imported_count),
      skipped_count: Number(b.skipped_count),
      error_count: Number(b.error_count),
    })),
  };
}
