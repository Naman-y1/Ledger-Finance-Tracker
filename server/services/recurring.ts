import crypto from 'node:crypto';
import type { DB } from '../db/database.js';
import type {
  CashFlowProjection,
  PendingRecurringItem,
  RecurringFrequency,
  RecurringPostMode,
  RecurringRule,
  TransactionType,
  UpcomingBillItem,
} from '../../shared/types.js';
import { daysInMonth, formatIsoDate, getTodayDate, shiftMonth } from '../../shared/dates.js';
import { buildFxLookup } from './fx.js';

function dateToUtcDays(dateStr: string): number {
  const [y, m, d] = dateStr.split('-').map(Number);
  return Math.floor(Date.UTC(y, m - 1, d) / 86_400_000);
}

function utcDaysToDate(days: number): string {
  const dt = new Date(days * 86_400_000);
  return formatIsoDate(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate());
}

export function addDaysToDate(dateStr: string, deltaDays: number): string {
  return utcDaysToDate(dateToUtcDays(dateStr) + deltaDays);
}

export function daysBetweenDates(fromDate: string, toDate: string): number {
  return dateToUtcDays(toDate) - dateToUtcDays(fromDate);
}

/**
 * Pure calendar date advancement for recurring schedules:
 * supports daily, weekly, monthly, and custom "last day of month" (Feb 28/29, Apr 30, Dec 31).
 */
export function computeNextDueDate(
  currentDate: string,
  spec: {
    frequency: RecurringFrequency;
    interval_count: number;
    day_of_month: number | null;
    is_last_day_of_month: boolean;
  }
): string {
  const step = Math.max(1, spec.interval_count);
  if (spec.frequency === 'daily') {
    return addDaysToDate(currentDate, step);
  }
  if (spec.frequency === 'weekly') {
    return addDaysToDate(currentDate, step * 7);
  }

  // Monthly
  const nextMonth = shiftMonth(currentDate.slice(0, 7), step);
  const [y, m] = nextMonth.split('-').map(Number);
  const maxDay = daysInMonth(y, m);
  if (spec.is_last_day_of_month) {
    return formatIsoDate(y, m, maxDay);
  }
  const desiredDay = spec.day_of_month ?? Number(currentDate.slice(8, 10));
  return formatIsoDate(y, m, Math.min(Math.max(1, desiredDay), maxDay));
}

export function computeInitialDueDate(spec: {
  start_date: string;
  frequency: RecurringFrequency;
  day_of_month: number | null;
  is_last_day_of_month: boolean;
  day_of_week: number | null;
}): string {
  if (spec.frequency === 'monthly') {
    const [y, m] = spec.start_date.slice(0, 7).split('-').map(Number);
    const maxDay = daysInMonth(y, m);
    const targetDay = spec.is_last_day_of_month
      ? maxDay
      : Math.min(Math.max(1, spec.day_of_month ?? Number(spec.start_date.slice(8, 10))), maxDay);
    const candidate = formatIsoDate(y, m, targetDay);
    if (candidate >= spec.start_date) return candidate;
    return computeNextDueDate(candidate, {
      frequency: 'monthly',
      interval_count: 1,
      day_of_month: spec.day_of_month,
      is_last_day_of_month: spec.is_last_day_of_month,
    });
  }
  if (spec.frequency === 'weekly' && spec.day_of_week !== null) {
    const startDays = dateToUtcDays(spec.start_date);
    // 1970-01-01 was Thursday (4)
    const currentDow = ((startDays + 4) % 7 + 7) % 7;
    const diff = (spec.day_of_week - currentDow + 7) % 7;
    return utcDaysToDate(startDays + diff);
  }
  return spec.start_date;
}

interface RawRuleRow {
  id: string;
  name: string;
  type: TransactionType;
  account_id: string;
  account_name: string;
  account_currency: string;
  to_account_id: string | null;
  to_account_name: string | null;
  category_id: string | null;
  category_name: string | null;
  category_color: string | null;
  amount_minor: number;
  merchant: string;
  note: string;
  frequency: RecurringFrequency;
  interval_count: number;
  day_of_month: number | null;
  is_last_day_of_month: number;
  day_of_week: number | null;
  start_date: string;
  end_date: string | null;
  next_due_date: string;
  post_mode: RecurringPostMode;
  is_active: number;
  created_at: string;
}

function mapRuleRow(r: RawRuleRow): RecurringRule {
  return {
    id: r.id,
    name: r.name,
    type: r.type,
    account_id: r.account_id,
    account_name: r.account_name,
    account_currency: r.account_currency,
    to_account_id: r.to_account_id,
    to_account_name: r.to_account_name,
    category_id: r.category_id,
    category_name: r.category_name,
    category_color: r.category_color,
    amount_minor: Number(r.amount_minor),
    merchant: r.merchant,
    note: r.note,
    frequency: r.frequency,
    interval_count: Number(r.interval_count),
    day_of_month: r.day_of_month === null ? null : Number(r.day_of_month),
    is_last_day_of_month: Number(r.is_last_day_of_month) === 1,
    day_of_week: r.day_of_week === null ? null : Number(r.day_of_week),
    start_date: r.start_date,
    end_date: r.end_date,
    next_due_date: r.next_due_date,
    post_mode: r.post_mode,
    is_active: Number(r.is_active) === 1,
    created_at: r.created_at,
  };
}

export async function listRecurringRules(db: DB, userId: string): Promise<RecurringRule[]> {
  const rows = await db.query<RawRuleRow>(
    `SELECT
      r.*,
      a.name AS account_name,
      a.currency AS account_currency,
      ta.name AS to_account_name,
      c.name AS category_name,
      c.color AS category_color
    FROM recurring_rules r
    INNER JOIN accounts a ON a.id = r.account_id AND a.user_id = r.user_id
    LEFT JOIN accounts ta ON ta.id = r.to_account_id AND ta.user_id = r.user_id
    LEFT JOIN categories c ON c.id = r.category_id AND c.user_id = r.user_id
    WHERE r.user_id = ?
    ORDER BY r.is_active DESC, r.next_due_date ASC`,
    [userId]
  );
  return rows.map(mapRuleRow);
}

async function insertPostedTransactionFromRule(
  tx: DB,
  userId: string,
  params: {
    type: TransactionType;
    account_id: string;
    to_account_id: string | null;
    category_id: string | null;
    amount_minor: number;
    date: string;
    merchant: string;
    note: string;
  }
): Promise<string> {
  const nowIso = new Date().toISOString();
  if (params.type === 'transfer' && params.to_account_id) {
    const groupId = crypto.randomUUID();
    const outId = crypto.randomUUID();
    const inId = crypto.randomUUID();
    await tx.execute(
      `INSERT INTO transactions (
        id, user_id, account_id, category_id, type, amount_minor, date, merchant, note,
        transfer_group_id, transfer_direction, is_refund, import_batch_id,
        reconciliation_status, tags_json, reimbursement_status, reimbursement_counterparty, reimbursable_minor, created_at
      ) VALUES (?, ?, ?, NULL, 'transfer', ?, ?, ?, ?, ?, 'out', 0, NULL, 'uncleared', '["Recurring"]', 'none', '', 0, ?)`,
      [outId, userId, params.account_id, params.amount_minor, params.date, params.merchant, params.note, groupId, nowIso]
    );
    await tx.execute(
      `INSERT INTO transactions (
        id, user_id, account_id, category_id, type, amount_minor, date, merchant, note,
        transfer_group_id, transfer_direction, is_refund, import_batch_id,
        reconciliation_status, tags_json, reimbursement_status, reimbursement_counterparty, reimbursable_minor, created_at
      ) VALUES (?, ?, ?, NULL, 'transfer', ?, ?, ?, ?, ?, 'in', 0, NULL, 'uncleared', '["Recurring"]', 'none', '', 0, ?)`,
      [inId, userId, params.to_account_id, params.amount_minor, params.date, params.merchant, params.note, groupId, nowIso]
    );
    return outId;
  }

  const txId = crypto.randomUUID();
  await tx.execute(
    `INSERT INTO transactions (
      id, user_id, account_id, category_id, type, amount_minor, date, merchant, note,
      transfer_group_id, transfer_direction, is_refund, import_batch_id,
      reconciliation_status, tags_json, reimbursement_status, reimbursement_counterparty, reimbursable_minor, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, 0, NULL, 'uncleared', '["Recurring"]', 'none', '', 0, ?)`,
    [
      txId,
      userId,
      params.account_id,
      params.category_id,
      params.type,
      params.amount_minor,
      params.date,
      params.merchant,
      params.note,
      nowIso,
    ]
  );
  return txId;
}

/**
 * Evaluates all due recurring rules up to `upToDate` for `userId`:
 * - `auto` rules post directly into transactions (including paired transfers).
 * - `review` rules queue into `recurring_occurrences` ("Pending Review" inbox).
 * Strictly idempotent via unique `(rule_id, due_date)` constraint.
 */
export async function processDueRecurringRules(
  db: DB,
  userId: string,
  upToDate: string = getTodayDate()
): Promise<{ autoPosted: number; queuedForReview: number }> {
  const rules = await listRecurringRules(db, userId);
  let autoPosted = 0;
  let queuedForReview = 0;
  const nowIso = new Date().toISOString();

  for (const rule of rules) {
    if (!rule.is_active) continue;
    let cursor = rule.next_due_date;
    let safety = 0;

    while (cursor <= upToDate && safety < 24) {
      if (rule.end_date && cursor > rule.end_date) {
        await db.execute(
          'UPDATE recurring_rules SET is_active = 0 WHERE id = ? AND user_id = ?',
          [rule.id, userId]
        );
        break;
      }

      const existingOcc = await db.queryOne<{ id: string }>(
        'SELECT id FROM recurring_occurrences WHERE rule_id = ? AND due_date = ? AND user_id = ?',
        [rule.id, cursor, userId]
      );

      const nextDate = computeNextDueDate(cursor, {
        frequency: rule.frequency,
        interval_count: rule.interval_count,
        day_of_month: rule.day_of_month,
        is_last_day_of_month: rule.is_last_day_of_month,
      });

      if (!existingOcc) {
        const merchant = rule.merchant || rule.name;
        await db.withTransaction(async (tx) => {
          if (rule.post_mode === 'auto') {
            const postedTxId = await insertPostedTransactionFromRule(tx, userId, {
              type: rule.type,
              account_id: rule.account_id,
              to_account_id: rule.to_account_id,
              category_id: rule.type === 'transfer' ? null : rule.category_id,
              amount_minor: rule.amount_minor,
              date: cursor,
              merchant,
              note: rule.note,
            });
            await tx.execute(
              `INSERT INTO recurring_occurrences (
                id, user_id, rule_id, due_date, amount_minor, merchant, note, category_id,
                status, posted_transaction_id, created_at
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'posted', ?, ?)`,
              [
                crypto.randomUUID(),
                userId,
                rule.id,
                cursor,
                rule.amount_minor,
                merchant,
                rule.note,
                rule.type === 'transfer' ? null : rule.category_id,
                postedTxId,
                nowIso,
              ]
            );
            autoPosted += 1;
          } else {
            await tx.execute(
              `INSERT INTO recurring_occurrences (
                id, user_id, rule_id, due_date, amount_minor, merchant, note, category_id,
                status, posted_transaction_id, created_at
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', NULL, ?)`,
              [
                crypto.randomUUID(),
                userId,
                rule.id,
                cursor,
                rule.amount_minor,
                merchant,
                rule.note,
                rule.type === 'transfer' ? null : rule.category_id,
                nowIso,
              ]
            );
            queuedForReview += 1;
          }

          const stillActive = !rule.end_date || nextDate <= rule.end_date ? 1 : 0;
          await tx.execute(
            'UPDATE recurring_rules SET next_due_date = ?, is_active = ? WHERE id = ? AND user_id = ?',
            [nextDate, stillActive, rule.id, userId]
          );
        });
      } else {
        await db.execute(
          'UPDATE recurring_rules SET next_due_date = ? WHERE id = ? AND user_id = ?',
          [nextDate, rule.id, userId]
        );
      }

      cursor = nextDate;
      safety += 1;
    }
  }

  return { autoPosted, queuedForReview };
}

export async function listPendingRecurringItems(
  db: DB,
  userId: string
): Promise<PendingRecurringItem[]> {
  const rows = await db.query<{
    id: string;
    rule_id: string;
    rule_name: string;
    type: TransactionType;
    account_id: string;
    account_name: string;
    account_currency: string;
    to_account_id: string | null;
    to_account_name: string | null;
    category_id: string | null;
    category_name: string | null;
    due_date: string;
    amount_minor: number;
    merchant: string;
    note: string;
    status: 'pending' | 'posted' | 'skipped';
    created_at: string;
  }>(
    `SELECT
      o.id,
      o.rule_id,
      r.name AS rule_name,
      r.type,
      r.account_id,
      a.name AS account_name,
      a.currency AS account_currency,
      r.to_account_id,
      ta.name AS to_account_name,
      o.category_id,
      c.name AS category_name,
      o.due_date,
      o.amount_minor,
      o.merchant,
      o.note,
      o.status,
      o.created_at
    FROM recurring_occurrences o
    INNER JOIN recurring_rules r ON r.id = o.rule_id AND r.user_id = o.user_id
    INNER JOIN accounts a ON a.id = r.account_id AND a.user_id = o.user_id
    LEFT JOIN accounts ta ON ta.id = r.to_account_id AND ta.user_id = o.user_id
    LEFT JOIN categories c ON c.id = o.category_id AND c.user_id = o.user_id
    WHERE o.user_id = ? AND o.status = 'pending'
    ORDER BY o.due_date ASC, o.created_at ASC`,
    [userId]
  );

  return rows.map((r) => ({
    ...r,
    amount_minor: Number(r.amount_minor),
  }));
}

export async function approvePendingOccurrence(
  db: DB,
  userId: string,
  occurrenceId: string,
  overrides: {
    amount_minor?: number;
    date?: string;
    merchant?: string;
    note?: string;
    category_id?: string | null;
  }
): Promise<{ transactionId: string }> {
  const occ = await db.queryOne<{
    id: string;
    rule_id: string;
    due_date: string;
    amount_minor: number;
    merchant: string;
    note: string;
    category_id: string | null;
    status: string;
    type: TransactionType;
    account_id: string;
    to_account_id: string | null;
  }>(
    `SELECT o.id, o.rule_id, o.due_date, o.amount_minor, o.merchant, o.note, o.category_id, o.status,
            r.type, r.account_id, r.to_account_id
     FROM recurring_occurrences o
     INNER JOIN recurring_rules r ON r.id = o.rule_id AND r.user_id = o.user_id
     WHERE o.id = ? AND o.user_id = ?`,
    [occurrenceId, userId]
  );

  if (!occ || occ.status !== 'pending') {
    throw new Error('Pending recurring item not found');
  }

  const nextCategoryId =
    occ.type === 'transfer'
      ? null
      : overrides.category_id !== undefined
        ? overrides.category_id
        : occ.category_id;

  if (nextCategoryId) {
    const cat = await db.queryOne<{ id: string }>(
      'SELECT id FROM categories WHERE id = ? AND user_id = ?',
      [nextCategoryId, userId]
    );
    if (!cat) throw new Error('Selected category not found');
  }

  let transactionId = '';
  await db.withTransaction(async (tx) => {
    transactionId = await insertPostedTransactionFromRule(tx, userId, {
      type: occ.type,
      account_id: occ.account_id,
      to_account_id: occ.to_account_id,
      category_id: nextCategoryId,
      amount_minor: overrides.amount_minor ?? Number(occ.amount_minor),
      date: overrides.date ?? occ.due_date,
      merchant: overrides.merchant ?? occ.merchant,
      note: overrides.note ?? occ.note,
    });

    await tx.execute(
      `UPDATE recurring_occurrences
       SET status = 'posted', posted_transaction_id = ?, amount_minor = ?, merchant = ?, note = ?, category_id = ?
       WHERE id = ? AND user_id = ?`,
      [
        transactionId,
        overrides.amount_minor ?? Number(occ.amount_minor),
        overrides.merchant ?? occ.merchant,
        overrides.note ?? occ.note,
        nextCategoryId,
        occurrenceId,
        userId,
      ]
    );
  });

  return { transactionId };
}

export async function skipPendingOccurrence(
  db: DB,
  userId: string,
  occurrenceId: string
): Promise<boolean> {
  const res = await db.execute(
    "UPDATE recurring_occurrences SET status = 'skipped' WHERE id = ? AND user_id = ? AND status = 'pending'",
    [occurrenceId, userId]
  );
  return res.affectedRows > 0;
}

/**
 * Computes Upcoming Bills (next `horizonDays` days) and End-of-Month Cash Flow Projection:
 * Projected Balance = Current Net Balance + Expected Income - Upcoming Bills.
 */
export async function getUpcomingAndProjection(
  db: DB,
  userId: string,
  workspaceCurrency: string,
  currentBalanceMinor: number,
  todayDate: string,
  horizonEndDate: string,
  horizonDays = 30
): Promise<{
  upcoming_bills: UpcomingBillItem[];
  cash_flow_projection: CashFlowProjection;
  pending_recurring_count: number;
}> {
  const [rules, pendingItems, fx] = await Promise.all([
    listRecurringRules(db, userId),
    listPendingRecurringItems(db, userId),
    buildFxLookup(db, userId),
  ]);

  const billsHorizonEnd = addDaysToDate(todayDate, horizonDays);
  const scanEnd = billsHorizonEnd > horizonEndDate ? billsHorizonEnd : horizonEndDate;

  const upcoming_bills: UpcomingBillItem[] = [];
  let expectedIncome = 0;
  let upcomingBills = 0;

  // Include already-queued pending review items due on or before horizonEndDate
  for (const p of pendingItems) {
    if (p.due_date <= horizonEndDate) {
      const converted = fx.convert(p.amount_minor, p.account_currency, workspaceCurrency, todayDate);
      if (p.type === 'income') expectedIncome += converted;
      else if (p.type === 'expense') upcomingBills += converted;
    }
  }

  for (const rule of rules) {
    if (!rule.is_active) continue;
    let cursor = rule.next_due_date;
    let safety = 0;
    while (cursor <= scanEnd && safety < 40) {
      if (rule.end_date && cursor > rule.end_date) break;

      const curCode = rule.account_currency ?? workspaceCurrency;
      if (cursor >= todayDate && cursor <= billsHorizonEnd) {
        upcoming_bills.push({
          rule_id: rule.id,
          name: rule.name,
          type: rule.type,
          due_date: cursor,
          days_until: daysBetweenDates(todayDate, cursor),
          amount_minor: rule.amount_minor,
          currency: curCode,
          account_name: rule.account_name ?? '',
          to_account_name: rule.to_account_name ?? null,
          category_name: rule.category_name ?? null,
          post_mode: rule.post_mode,
        });
      }

      if (cursor >= todayDate && cursor <= horizonEndDate) {
        const converted = fx.convert(rule.amount_minor, curCode, workspaceCurrency, cursor);
        if (rule.type === 'income') expectedIncome += converted;
        else if (rule.type === 'expense') upcomingBills += converted;
      }

      cursor = computeNextDueDate(cursor, {
        frequency: rule.frequency,
        interval_count: rule.interval_count,
        day_of_month: rule.day_of_month,
        is_last_day_of_month: rule.is_last_day_of_month,
      });
      safety += 1;
    }
  }

  upcoming_bills.sort((a, b) => a.due_date.localeCompare(b.due_date));

  return {
    upcoming_bills,
    cash_flow_projection: {
      current_balance_minor: currentBalanceMinor,
      expected_income_minor: expectedIncome,
      upcoming_bills_minor: upcomingBills,
      projected_end_of_month_minor: currentBalanceMinor + expectedIncome - upcomingBills,
      horizon_end_date: horizonEndDate,
    },
    pending_recurring_count: pendingItems.length,
  };
}
