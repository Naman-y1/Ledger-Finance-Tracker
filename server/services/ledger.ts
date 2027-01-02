import type { DB } from '../db/database.js';
import type {
  AccountWithBalance,
  AppSettings,
  Budget,
  BudgetStatus,
  BudgetsResponse,
  CalendarSystem,
  CategoryWithUsage,
  DashboardResponse,
  ImportBatch,
  NetWorthPoint,
  PaginatedTransactions,
  ReconciliationStatus,
  ReimbursementStatus,
  ReportsResponse,
  SupportedCurrency,
  TransactionDetail,
  TransactionSplit,
  UserDataExport,
} from '../../shared/types.js';
import {
  formatMonthLabel,
  getMonthBounds,
  getRecentMonths,
  getTodayDate,
  shiftMonth,
} from '../../shared/dates.js';
import {
  formatBsMonthLabel,
  getBsMonthBounds,
  getRecentBsMonths,
  shiftBsMonth,
} from '../../shared/bsCalendar.js';
import { DEFAULT_CURRENCY, percentChangeMinor, percentOfMinor } from '../../shared/money.js';
import { buildFxLookup } from './fx.js';
import { getUpcomingAndProjection, listRecurringRules, processDueRecurringRules } from './recurring.js';
import { listSavingsGoals } from './goals.js';
import { listCategorizationRules } from './rules.js';
import { listFxRates } from './fx.js';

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

export function resolvePeriodBounds(
  monthStr: string,
  calendar: CalendarSystem = 'ad'
): { start: string; end: string } {
  return calendar === 'bs' ? getBsMonthBounds(monthStr) : getMonthBounds(monthStr);
}

export function shiftPeriodMonth(
  monthStr: string,
  delta: number,
  calendar: CalendarSystem = 'ad'
): string {
  return calendar === 'bs' ? shiftBsMonth(monthStr, delta) : shiftMonth(monthStr, delta);
}

export function recentPeriodMonths(
  anchorMonth: string,
  count: number,
  calendar: CalendarSystem = 'ad'
): string[] {
  return calendar === 'bs'
    ? getRecentBsMonths(anchorMonth, count)
    : getRecentMonths(anchorMonth, count);
}

export function formatPeriodLabel(
  monthStr: string,
  calendar: CalendarSystem = 'ad',
  short = true
): string {
  return calendar === 'bs'
    ? formatBsMonthLabel(monthStr, short)
    : formatMonthLabel(monthStr, short);
}

export async function getUserSettings(db: DB, userId: string): Promise<AppSettings> {
  const row = await db.queryOne<{
    currency: string;
    calendar_system?: string;
    number_format?: string;
  }>(
    'SELECT currency, calendar_system, number_format FROM user_settings WHERE user_id = ?',
    [userId]
  );

  if (row) {
    return {
      currency: (row.currency as SupportedCurrency) || DEFAULT_CURRENCY,
      calendar_system: row.calendar_system === 'bs' ? 'bs' : 'ad',
      number_format: row.number_format === 'south_asian' ? 'south_asian' : 'standard',
    };
  }

  const accRow = await db.queryOne<{ currency: string }>(
    'SELECT currency FROM accounts WHERE user_id = ? AND is_archived = 0 ORDER BY created_at ASC LIMIT 1',
    [userId]
  );
  return {
    currency: (accRow?.currency as SupportedCurrency | undefined) ?? DEFAULT_CURRENCY,
    calendar_system: 'ad',
    number_format: 'standard',
  };
}

export async function getPrimaryCurrency(db: DB, userId: string): Promise<SupportedCurrency> {
  return (await getUserSettings(db, userId)).currency;
}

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

async function getConvertedBalanceBreakdown(
  db: DB,
  userId: string,
  targetCurrency: string,
  asOfDate?: string
): Promise<{ assets_minor: number; liabilities_minor: number; net_worth_minor: number }> {
  const dateFilter = asOfDate ? 'AND t.date <= ?' : '';
  const params = asOfDate ? [userId, asOfDate] : [userId];

  const rows = await db.query<{
    id: string;
    currency: string;
    initial_balance_minor: number;
    tx_delta_minor: number;
  }>(
    `SELECT
      a.id,
      a.currency,
      a.initial_balance_minor,
      COALESCE(SUM(
        CASE
          WHEN t.type = 'income' THEN t.amount_minor
          WHEN t.type = 'expense' AND t.is_refund = 0 THEN -t.amount_minor
          WHEN t.type = 'expense' AND t.is_refund = 1 THEN t.amount_minor
          WHEN t.type = 'transfer' AND t.transfer_direction = 'in' THEN t.amount_minor
          WHEN t.type = 'transfer' AND t.transfer_direction = 'out' THEN -t.amount_minor
          ELSE 0
        END
      ), 0) AS tx_delta_minor
    FROM accounts a
    LEFT JOIN transactions t ON t.account_id = a.id AND t.user_id = a.user_id ${dateFilter}
    WHERE a.user_id = ? AND a.is_archived = 0
    GROUP BY a.id, a.currency, a.initial_balance_minor`,
    asOfDate ? [asOfDate, userId] : [userId]
  );

  void params;
  const fx = await buildFxLookup(db, userId);
  const fxDate = asOfDate ?? getTodayDate();

  let assets = 0;
  let liabilities = 0;
  for (const r of rows) {
    const rawBal = Number(r.initial_balance_minor) + Number(r.tx_delta_minor);
    const converted = fx.convert(rawBal, r.currency, targetCurrency, fxDate);
    if (converted >= 0) assets += converted;
    else liabilities += Math.abs(converted);
  }

  return {
    assets_minor: assets,
    liabilities_minor: liabilities,
    net_worth_minor: assets - liabilities,
  };
}

export async function getTotalNetBalance(
  db: DB,
  userId: string,
  asOfDate?: string
): Promise<number> {
  const currency = await getPrimaryCurrency(db, userId);
  const breakdown = await getConvertedBalanceBreakdown(db, userId, currency, asOfDate);
  return breakdown.net_worth_minor;
}

/**
 * Computes net income and personal net expense for a date range,
 * converting foreign account entries to workspace currency via FX snapshots
 * and excluding shared reimbursable portions (reimbursement_status != 'none') from personal expense.
 */
export async function getRangeTotals(
  db: DB,
  userId: string,
  start: string,
  end: string,
  workspaceCurrency?: string
): Promise<{ income_minor: number; expense_minor: number; net_cash_flow_minor: number }> {
  const targetCur = workspaceCurrency ?? (await getPrimaryCurrency(db, userId));
  const fx = await buildFxLookup(db, userId);

  const rows = await db.query<{
    type: 'income' | 'expense';
    amount_minor: number;
    is_refund: number;
    reimbursement_status: string;
    reimbursable_minor: number;
    date: string;
    currency: string;
  }>(
    `SELECT t.type, t.amount_minor, t.is_refund, t.reimbursement_status, t.reimbursable_minor, t.date, a.currency
     FROM transactions t
     INNER JOIN accounts a ON a.id = t.account_id AND a.user_id = t.user_id
     WHERE t.user_id = ? AND t.date >= ? AND t.date <= ? AND t.type != 'transfer'`,
    [userId, start, end]
  );

  let income = 0;
  let expense = 0;
  for (const r of rows) {
    const rawAmt = Number(r.amount_minor);
    if (r.type === 'income') {
      income += fx.convert(rawAmt, r.currency, targetCur, r.date);
    } else if (Number(r.is_refund) === 1) {
      expense -= fx.convert(rawAmt, r.currency, targetCur, r.date);
    } else {
      const reimb =
        r.reimbursement_status === 'owed' || r.reimbursement_status === 'settled'
          ? Math.min(rawAmt, Number(r.reimbursable_minor ?? 0))
          : 0;
      const personalShare = Math.max(0, rawAmt - reimb);
      expense += fx.convert(personalShare, r.currency, targetCur, r.date);
    }
  }

  return {
    income_minor: income,
    expense_minor: expense,
    net_cash_flow_minor: income - expense,
  };
}

export async function getMonthTotals(
  db: DB,
  userId: string,
  monthStr: string,
  calendar: CalendarSystem = 'ad'
): Promise<{ income_minor: number; expense_minor: number; net_cash_flow_minor: number }> {
  const { start, end } = resolvePeriodBounds(monthStr, calendar);
  return getRangeTotals(db, userId, start, end);
}

/**
 * Split-aware, FX-aware, shared-expense-aware category spending map for [start, end].
 * When a transaction has child `transaction_splits`, attributes spending to each split category.
 */
async function getCategorySpendMap(
  db: DB,
  userId: string,
  start: string,
  end: string,
  targetCurrency: string
): Promise<Map<string | null, { amount_minor: number; transaction_count: number }>> {
  const fx = await buildFxLookup(db, userId);

  const txRows = await db.query<{
    id: string;
    category_id: string | null;
    amount_minor: number;
    is_refund: number;
    reimbursement_status: string;
    reimbursable_minor: number;
    date: string;
    currency: string;
  }>(
    `SELECT t.id, t.category_id, t.amount_minor, t.is_refund, t.reimbursement_status, t.reimbursable_minor, t.date, a.currency
     FROM transactions t
     INNER JOIN accounts a ON a.id = t.account_id AND a.user_id = t.user_id
     WHERE t.user_id = ? AND t.type = 'expense' AND t.date >= ? AND t.date <= ?`,
    [userId, start, end]
  );

  const splitsByTx = new Map<string, Array<{ category_id: string | null; amount_minor: number }>>();
  if (txRows.length > 0) {
    const ids = txRows.map((t) => t.id);
    const placeholders = ids.map(() => '?').join(', ');
    const splitRows = await db.query<{
      transaction_id: string;
      category_id: string | null;
      amount_minor: number;
    }>(
      `SELECT transaction_id, category_id, amount_minor
       FROM transaction_splits
       WHERE user_id = ? AND transaction_id IN (${placeholders})`,
      [userId, ...ids]
    );
    for (const s of splitRows) {
      const arr = splitsByTx.get(s.transaction_id) ?? [];
      arr.push({ category_id: s.category_id, amount_minor: Number(s.amount_minor) });
      splitsByTx.set(s.transaction_id, arr);
    }
  }

  const map = new Map<string | null, { amount_minor: number; transaction_count: number }>();
  const add = (catId: string | null, delta: number) => {
    const prev = map.get(catId) ?? { amount_minor: 0, transaction_count: 0 };
    prev.amount_minor += delta;
    prev.transaction_count += 1;
    map.set(catId, prev);
  };

  for (const t of txRows) {
    const rawAmt = Number(t.amount_minor);
    const isRefund = Number(t.is_refund) === 1;
    const splits = splitsByTx.get(t.id);

    if (splits && splits.length > 0) {
      // Scale splits if there is a reimbursable deduction on the parent
      const reimb =
        !isRefund &&
        (t.reimbursement_status === 'owed' || t.reimbursement_status === 'settled')
          ? Math.min(rawAmt, Number(t.reimbursable_minor ?? 0))
          : 0;
      const personalTotal = Math.max(0, rawAmt - reimb);

      let remainingPersonal = personalTotal;
      splits.forEach((s, idx) => {
        const portion =
          reimb === 0
            ? s.amount_minor
            : idx === splits.length - 1
              ? remainingPersonal
              : Math.round((s.amount_minor * personalTotal) / Math.max(1, rawAmt));
        remainingPersonal -= portion;
        const converted = fx.convert(portion, t.currency, targetCurrency, t.date);
        add(s.category_id, isRefund ? -converted : converted);
      });
    } else {
      const reimb =
        !isRefund &&
        (t.reimbursement_status === 'owed' || t.reimbursement_status === 'settled')
          ? Math.min(rawAmt, Number(t.reimbursable_minor ?? 0))
          : 0;
      const netRaw = isRefund ? -rawAmt : Math.max(0, rawAmt - reimb);
      const converted = fx.convert(netRaw, t.currency, targetCurrency, t.date);
      add(t.category_id, converted);
    }
  }

  return map;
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
      (SELECT COUNT(*) FROM transactions t WHERE t.category_id = c.id AND t.user_id = c.user_id) +
      (SELECT COUNT(*) FROM transaction_splits s WHERE s.category_id = c.id AND s.user_id = c.user_id) AS transaction_count,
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
  reconciliation_status: string | null;
  tags_json: string | null;
  reimbursement_status: string | null;
  reimbursement_counterparty: string | null;
  reimbursable_minor: number | null;
  created_at: string;
  account_name: string;
  account_currency: string;
  category_name: string | null;
  category_color: string | null;
  category_icon: string | null;
  counterpart_account_id: string | null;
  counterpart_account_name: string | null;
}

function parseTagsJson(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return parsed.filter((x): x is string => typeof x === 'string' && x.trim().length > 0);
    }
  } catch {
    // ignore malformed json
  }
  return [];
}

async function hydrateTransactions(
  db: DB,
  userId: string,
  rows: RawTxDetailRow[]
): Promise<TransactionDetail[]> {
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.id);
  const placeholders = ids.map(() => '?').join(', ');

  const [splitRows, receiptCountRows] = await Promise.all([
    db.query<{
      id: string;
      transaction_id: string;
      category_id: string | null;
      category_name: string | null;
      category_color: string | null;
      category_icon: string | null;
      amount_minor: number;
      note: string;
    }>(
      `SELECT s.id, s.transaction_id, s.category_id, s.amount_minor, s.note,
              c.name AS category_name, c.color AS category_color, c.icon AS category_icon
       FROM transaction_splits s
       LEFT JOIN categories c ON c.id = s.category_id AND c.user_id = s.user_id
       WHERE s.user_id = ? AND s.transaction_id IN (${placeholders})`,
      [userId, ...ids]
    ),
    db.query<{ transaction_id: string; cnt: number }>(
      `SELECT transaction_id, COUNT(*) AS cnt
       FROM receipts
       WHERE user_id = ? AND transaction_id IN (${placeholders})
       GROUP BY transaction_id`,
      [userId, ...ids]
    ),
  ]);

  const splitsMap = new Map<string, TransactionSplit[]>();
  for (const s of splitRows) {
    const arr = splitsMap.get(s.transaction_id) ?? [];
    arr.push({
      id: s.id,
      transaction_id: s.transaction_id,
      category_id: s.category_id,
      category_name: s.category_name,
      category_color: s.category_color,
      category_icon: s.category_icon,
      amount_minor: Number(s.amount_minor),
      note: s.note,
    });
    splitsMap.set(s.transaction_id, arr);
  }

  const receiptCountMap = new Map(
    receiptCountRows.map((rc) => [rc.transaction_id, Number(rc.cnt)])
  );

  return rows.map((r) => ({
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
    reconciliation_status: (r.reconciliation_status as ReconciliationStatus) || 'uncleared',
    tags: parseTagsJson(r.tags_json),
    reimbursement_status: (r.reimbursement_status as ReimbursementStatus) || 'none',
    reimbursement_counterparty: r.reimbursement_counterparty ?? '',
    reimbursable_minor: Number(r.reimbursable_minor ?? 0),
    created_at: r.created_at,
    account_name: r.account_name,
    account_currency: r.account_currency,
    category_name: r.category_name,
    category_color: r.category_color,
    category_icon: r.category_icon,
    counterpart_account_id: r.counterpart_account_id,
    counterpart_account_name: r.counterpart_account_name,
    splits: splitsMap.get(r.id) ?? [],
    receipt_count: receiptCountMap.get(r.id) ?? 0,
  }));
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
    t.reconciliation_status,
    t.tags_json,
    t.reimbursement_status,
    t.reimbursement_counterparty,
    t.reimbursable_minor,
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
  reconciliationStatus?: ReconciliationStatus;
  reimbursementStatus?: ReimbursementStatus;
  tag?: string;
  page?: number;
  pageSize?: number;
}

function escapeLikePattern(raw: string): string {
  return raw.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

export async function queryTransactions(
  db: DB,
  userId: string,
  filters: TransactionQueryFilters
): Promise<PaginatedTransactions> {
  const conditions: string[] = ['t.user_id = ?'];
  const params: (string | number)[] = [userId];

  if (filters.search && filters.search.trim()) {
    const cleanSearch = escapeLikePattern(filters.search.trim().slice(0, 100).toLowerCase());
    const pattern = `%${cleanSearch}%`;
    conditions.push(
      "(LOWER(t.merchant) LIKE ? ESCAPE '\\\\' OR LOWER(t.note) LIKE ? ESCAPE '\\\\' OR LOWER(COALESCE(t.tags_json, '')) LIKE ? ESCAPE '\\\\')"
    );
    params.push(pattern, pattern, pattern);
  }
  if (filters.accountId) {
    conditions.push('t.account_id = ?');
    params.push(filters.accountId);
  }
  if (filters.categoryId) {
    if (filters.categoryId === 'uncategorized') {
      conditions.push("t.category_id IS NULL AND t.type != 'transfer'");
    } else {
      conditions.push(
        '(t.category_id = ? OR EXISTS (SELECT 1 FROM transaction_splits sp WHERE sp.transaction_id = t.id AND sp.user_id = t.user_id AND sp.category_id = ?))'
      );
      params.push(filters.categoryId, filters.categoryId);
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
  if (filters.reconciliationStatus) {
    conditions.push('t.reconciliation_status = ?');
    params.push(filters.reconciliationStatus);
  }
  if (filters.reimbursementStatus) {
    conditions.push('t.reimbursement_status = ?');
    params.push(filters.reimbursementStatus);
  }
  if (filters.tag && filters.tag.trim()) {
    const cleanTag = escapeLikePattern(filters.tag.trim().slice(0, 64).toLowerCase());
    conditions.push("LOWER(COALESCE(t.tags_json, '')) LIKE ? ESCAPE '\\\\'");
    params.push(`%"${cleanTag}"%`);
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
    items: await hydrateTransactions(db, userId, rows),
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
  if (!row) return null;
  const hydrated = await hydrateTransactions(db, userId, [row]);
  return hydrated[0] ?? null;
}

export async function getCategoryMonthSpent(
  db: DB,
  userId: string,
  categoryId: string,
  monthStr: string,
  calendar: CalendarSystem = 'ad'
): Promise<number> {
  const { start, end } = resolvePeriodBounds(monthStr, calendar);
  const currency = await getPrimaryCurrency(db, userId);
  const spendMap = await getCategorySpendMap(db, userId, start, end, currency);
  return spendMap.get(categoryId)?.amount_minor ?? 0;
}

async function computeRolloverMinor(
  db: DB,
  userId: string,
  categoryId: string,
  monthStr: string,
  calendar: CalendarSystem = 'ad',
  depth = 0
): Promise<number> {
  if (depth >= 6) return 0;
  const prevMonth = shiftPeriodMonth(monthStr, -1, calendar);
  const prevBudget = await db.queryOne<{ limit_minor: number; rollover_enabled: number }>(
    'SELECT limit_minor, rollover_enabled FROM budgets WHERE user_id = ? AND category_id = ? AND month = ?',
    [userId, categoryId, prevMonth]
  );

  if (!prevBudget) return 0;

  const prevRollover =
    Number(prevBudget.rollover_enabled) === 1
      ? await computeRolloverMinor(db, userId, categoryId, prevMonth, calendar, depth + 1)
      : 0;
  const prevEffective = Number(prevBudget.limit_minor) + prevRollover;
  const prevSpent = Math.max(
    0,
    await getCategoryMonthSpent(db, userId, categoryId, prevMonth, calendar)
  );
  return Math.max(0, prevEffective - prevSpent);
}

export async function getBudgetsForMonth(
  db: DB,
  userId: string,
  monthStr: string,
  calendar: CalendarSystem = 'ad'
): Promise<BudgetsResponse> {
  const { start, end } = resolvePeriodBounds(monthStr, calendar);
  const currency = await getPrimaryCurrency(db, userId);

  const [expenseCategories, budgetRows, spendMap] = await Promise.all([
    db.query<{ id: string; name: string; color: string; icon: string }>(
      "SELECT id, name, color, icon FROM categories WHERE user_id = ? AND type = 'expense' ORDER BY name ASC",
      [userId]
    ),
    db.query<{
      id: string;
      category_id: string;
      limit_minor: number;
      rollover_enabled: number;
    }>('SELECT id, category_id, limit_minor, rollover_enabled FROM budgets WHERE user_id = ? AND month = ?', [
      userId,
      monthStr,
    ]),
    getCategorySpendMap(db, userId, start, end, currency),
  ]);

  const budgetMap = new Map(budgetRows.map((b) => [b.category_id, b]));
  let totalSpentAll = 0;
  for (const val of spendMap.values()) {
    totalSpentAll += val.amount_minor;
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
    const spent_minor = spendMap.get(cat.id)?.amount_minor ?? 0;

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
      ? await computeRolloverMinor(db, userId, cat.id, monthStr, calendar)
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
    currency,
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
  monthStr: string,
  calendar: CalendarSystem = 'ad'
): Promise<DashboardResponse> {
  // Automatically process any due recurring rules (auto-post or queue into pending inbox)
  const todayDate = getTodayDate();
  await processDueRecurringRules(db, userId, todayDate);

  const prevMonth = shiftPeriodMonth(monthStr, -1, calendar);
  const { start, end } = resolvePeriodBounds(monthStr, calendar);
  const { start: prevStart, end: prevEnd } = resolvePeriodBounds(prevMonth, calendar);
  const currency = await getPrimaryCurrency(db, userId);

  const [curTotals, prevTotals, curBal, prevBal, liveBal, spendMap, categories, recentRows, budgets, owedRows] =
    await Promise.all([
      getRangeTotals(db, userId, start, end, currency),
      getRangeTotals(db, userId, prevStart, prevEnd, currency),
      getConvertedBalanceBreakdown(db, userId, currency, end),
      getConvertedBalanceBreakdown(db, userId, currency, prevEnd),
      getConvertedBalanceBreakdown(db, userId, currency),
      getCategorySpendMap(db, userId, start, end, currency),
      db.query<{ id: string; name: string; color: string; icon: string }>(
        'SELECT id, name, color, icon FROM categories WHERE user_id = ?',
        [userId]
      ),
      db.query<RawTxDetailRow>(
        `${TX_DETAIL_SELECT}
         WHERE t.user_id = ? AND t.date >= ? AND t.date <= ?
         ORDER BY t.date DESC, t.created_at DESC, t.id DESC
         LIMIT 5`,
        [userId, start, end]
      ),
      getBudgetsForMonth(db, userId, monthStr, calendar),
      db.query<{
        reimbursement_status: string;
        reimbursable_minor: number;
        currency: string;
        date: string;
      }>(
        `SELECT t.reimbursement_status, t.reimbursable_minor, a.currency, t.date
         FROM transactions t
         INNER JOIN accounts a ON a.id = t.account_id AND a.user_id = t.user_id
         WHERE t.user_id = ? AND t.reimbursement_status IN ('owed', 'settled') AND t.reimbursable_minor > 0`,
        [userId]
      ),
    ]);

  const catInfoMap = new Map(categories.map((c) => [c.id, c]));
  const positiveSlices: Array<{
    category_id: string | null;
    category_name: string;
    category_color: string;
    category_icon: string;
    amount_minor: number;
    transaction_count: number;
  }> = [];

  for (const [cid, entry] of spendMap.entries()) {
    if (entry.amount_minor <= 0) continue;
    const info = cid ? catInfoMap.get(cid) : undefined;
    positiveSlices.push({
      category_id: cid,
      category_name: info?.name ?? 'Uncategorized',
      category_color: info?.color ?? '#71717a',
      category_icon: info?.icon ?? 'tag',
      amount_minor: entry.amount_minor,
      transaction_count: entry.transaction_count,
    });
  }
  positiveSlices.sort((a, b) => b.amount_minor - a.amount_minor);
  const sliceTotal = positiveSlices.reduce((acc, r) => acc + r.amount_minor, 0);

  const spending_by_category = positiveSlices.map((r) => ({
    ...r,
    share_pct: percentOfMinor(r.amount_minor, sliceTotal),
  }));

  const budget_alerts = budgets.items
    .filter((b) => b.has_budget && b.percent_used >= 80)
    .sort((a, b) => b.percent_used - a.percent_used);

  const projection = await getUpcomingAndProjection(
    db,
    userId,
    currency,
    liveBal.net_worth_minor,
    todayDate,
    end >= todayDate ? end : todayDate,
    30
  );

  const fx = await buildFxLookup(db, userId);
  let owedMinor = 0;
  let owedCount = 0;
  let settledMinor = 0;
  for (const r of owedRows) {
    const conv = fx.convert(Number(r.reimbursable_minor), r.currency, currency, r.date);
    if (r.reimbursement_status === 'owed') {
      owedMinor += conv;
      owedCount += 1;
    } else if (r.reimbursement_status === 'settled') {
      settledMinor += conv;
    }
  }

  return {
    month: monthStr,
    previous_month: prevMonth,
    currency,
    kpis: {
      total_net_balance_minor: curBal.net_worth_minor,
      previous_net_balance_minor: prevBal.net_worth_minor,
      net_balance_change_pct: percentChangeMinor(curBal.net_worth_minor, prevBal.net_worth_minor),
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
    recent_transactions: await hydrateTransactions(db, userId, recentRows),
    budget_alerts,
    upcoming_bills: projection.upcoming_bills,
    cash_flow_projection: projection.cash_flow_projection,
    pending_recurring_count: projection.pending_recurring_count,
    shared_owed_summary: {
      owed_minor: owedMinor,
      owed_count: owedCount,
      settled_minor: settledMinor,
    },
  };
}

export async function getReportsData(
  db: DB,
  userId: string,
  anchorMonthStr: string,
  calendar: CalendarSystem = 'ad',
  netWorthMonths = 12
): Promise<ReportsResponse> {
  const safeNwMonths = [6, 12, 24].includes(netWorthMonths) ? netWorthMonths : 12;
  const prevMonth = shiftPeriodMonth(anchorMonthStr, -1, calendar);
  const sixMonths = recentPeriodMonths(anchorMonthStr, 6, calendar);
  const nwMonths = recentPeriodMonths(anchorMonthStr, safeNwMonths, calendar);
  const currency = await getPrimaryCurrency(db, userId);

  const six_month_series = await Promise.all(
    sixMonths.map(async (m) => {
      const { start, end } = resolvePeriodBounds(m, calendar);
      const totals = await getRangeTotals(db, userId, start, end, currency);
      return {
        month: m,
        label: formatPeriodLabel(m, calendar, true),
        income_minor: totals.income_minor,
        expense_minor: totals.expense_minor,
        net_cash_flow_minor: totals.net_cash_flow_minor,
      };
    })
  );

  const net_worth_series: NetWorthPoint[] = await Promise.all(
    nwMonths.map(async (m) => {
      const { end } = resolvePeriodBounds(m, calendar);
      const b = await getConvertedBalanceBreakdown(db, userId, currency, end);
      return {
        month: m,
        label: formatPeriodLabel(m, calendar, true),
        assets_minor: b.assets_minor,
        liabilities_minor: b.liabilities_minor,
        net_worth_minor: b.net_worth_minor,
      };
    })
  );

  const { start: curStart, end: curEnd } = resolvePeriodBounds(anchorMonthStr, calendar);
  const { start: prevStart, end: prevEnd } = resolvePeriodBounds(prevMonth, calendar);
  const fx = await buildFxLookup(db, userId);

  const merchantTxRows = await db.query<{
    merchant: string;
    amount_minor: number;
    is_refund: number;
    reimbursement_status: string;
    reimbursable_minor: number;
    date: string;
    currency: string;
  }>(
    `SELECT t.merchant, t.amount_minor, t.is_refund, t.reimbursement_status, t.reimbursable_minor, t.date, a.currency
     FROM transactions t
     INNER JOIN accounts a ON a.id = t.account_id AND a.user_id = t.user_id
     WHERE t.user_id = ? AND t.type = 'expense' AND t.date >= ? AND t.date <= ?`,
    [userId, curStart, curEnd]
  );

  const merchantMap = new Map<string, { display: string; amount: number; count: number }>();
  for (const r of merchantTxRows) {
    const display = r.merchant.trim() || 'Unnamed merchant';
    const key = display.toLowerCase();
    const rawAmt = Number(r.amount_minor);
    const reimb =
      Number(r.is_refund) === 0 &&
      (r.reimbursement_status === 'owed' || r.reimbursement_status === 'settled')
        ? Math.min(rawAmt, Number(r.reimbursable_minor ?? 0))
        : 0;
    const netRaw = Number(r.is_refund) === 1 ? -rawAmt : Math.max(0, rawAmt - reimb);
    const converted = fx.convert(netRaw, r.currency, currency, r.date);

    const prev = merchantMap.get(key) ?? { display, amount: 0, count: 0 };
    prev.amount += converted;
    prev.count += 1;
    merchantMap.set(key, prev);
  }

  const curExpenseTotal = (await getRangeTotals(db, userId, curStart, curEnd, currency)).expense_minor;
  const top_merchants = Array.from(merchantMap.values())
    .filter((m) => m.amount > 0)
    .sort((a, b) => b.amount - a.amount)
    .slice(0, 5)
    .map((m) => ({
      merchant: m.display,
      amount_minor: m.amount,
      transaction_count: m.count,
      share_pct: percentOfMinor(m.amount, Math.max(curExpenseTotal, 0)),
    }));

  const [expenseCats, thisMap, lastMap] = await Promise.all([
    db.query<{ id: string; name: string; color: string; icon: string }>(
      "SELECT id, name, color, icon FROM categories WHERE user_id = ? AND type = 'expense' ORDER BY name ASC",
      [userId]
    ),
    getCategorySpendMap(db, userId, curStart, curEnd, currency),
    getCategorySpendMap(db, userId, prevStart, prevEnd, currency),
  ]);

  const category_comparison: ReportsResponse['category_comparison'] = expenseCats.map((cat) => {
    const thisVal = thisMap.get(cat.id)?.amount_minor ?? 0;
    const lastVal = lastMap.get(cat.id)?.amount_minor ?? 0;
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

  const uncatThis = thisMap.get(null)?.amount_minor ?? 0;
  const uncatLast = lastMap.get(null)?.amount_minor ?? 0;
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
    net_worth_series,
    net_worth_months: safeNwMonths,
    top_merchants,
    category_comparison,
  };
}

export async function exportUserData(db: DB, userId: string): Promise<UserDataExport> {
  const userRow = await db.queryOne<{
    id: string;
    username: string;
    email: string | null;
    created_at: string;
  }>('SELECT id, username, email, created_at FROM users WHERE id = ?', [userId]);
  if (!userRow) throw new Error('User not found');

  const [
    settings,
    accounts,
    categories,
    budgetRows,
    txRows,
    batchRows,
    recurring_rules,
    savings_goals,
    fx_rates,
    categorization_rules,
  ] = await Promise.all([
    getUserSettings(db, userId),
    getAccountsWithBalances(db, userId, true),
    getCategoriesWithUsage(db, userId),
    db.query<{
      id: string;
      category_id: string;
      month: string;
      limit_minor: number;
      rollover_enabled: number;
    }>('SELECT id, category_id, month, limit_minor, rollover_enabled FROM budgets WHERE user_id = ? ORDER BY month DESC', [
      userId,
    ]),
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
    listRecurringRules(db, userId),
    listSavingsGoals(db, userId),
    listFxRates(db, userId),
    listCategorizationRules(db, userId),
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
    settings,
    accounts,
    categories,
    budgets,
    transactions: await hydrateTransactions(db, userId, txRows),
    import_batches: batchRows.map((b) => ({
      ...b,
      imported_count: Number(b.imported_count),
      skipped_count: Number(b.skipped_count),
      error_count: Number(b.error_count),
    })),
    recurring_rules,
    savings_goals,
    fx_rates,
    categorization_rules,
  };
}
