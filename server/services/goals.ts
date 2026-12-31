import crypto from 'node:crypto';
import type { DB } from '../db/database.js';
import type { SavingsGoal } from '../../shared/types.js';
import { getTodayDate } from '../../shared/dates.js';
import { percentOfMinor } from '../../shared/money.js';
import { getAccountsWithBalances, getPrimaryCurrency } from './ledger.js';

function monthsUntilDeadline(todayDate: string, deadlineDate: string): number {
  const [ty, tm, td] = todayDate.split('-').map(Number);
  const [dy, dm, dd] = deadlineDate.split('-').map(Number);
  if (deadlineDate <= todayDate) return 0;
  const rawMonths = (dy - ty) * 12 + (dm - tm) + (dd > td ? 1 : 0);
  return Math.max(1, rawMonths);
}

export async function listSavingsGoals(
  db: DB,
  userId: string,
  todayDate: string = getTodayDate()
): Promise<SavingsGoal[]> {
  const [rows, accounts, primaryCurrency] = await Promise.all([
    db.query<{
      id: string;
      name: string;
      target_minor: number;
      saved_minor: number;
      deadline_date: string | null;
      linked_account_id: string | null;
      color: string;
      note: string;
      is_completed: number;
      created_at: string;
    }>(
      'SELECT * FROM savings_goals WHERE user_id = ? ORDER BY is_completed ASC, deadline_date IS NULL ASC, deadline_date ASC, created_at ASC',
      [userId]
    ),
    getAccountsWithBalances(db, userId, true),
    getPrimaryCurrency(db, userId),
  ]);

  const accMap = new Map(accounts.map((a) => [a.id, a]));

  return rows.map((r) => {
    const target = Number(r.target_minor);
    const manualSaved = Number(r.saved_minor);
    const linked = r.linked_account_id ? accMap.get(r.linked_account_id) ?? null : null;
    const effectiveSaved = linked ? Math.max(0, linked.live_balance_minor) : manualSaved;
    const remaining = Math.max(0, target - effectiveSaved);
    const percentComplete = percentOfMinor(effectiveSaved, target);

    let monthsRemaining: number | null = null;
    let requiredMonthly: number | null = null;
    if (r.deadline_date) {
      monthsRemaining = monthsUntilDeadline(todayDate, r.deadline_date);
      if (remaining === 0) {
        requiredMonthly = 0;
      } else if (monthsRemaining > 0) {
        // Pure integer ceiling division
        requiredMonthly = Math.floor((remaining + monthsRemaining - 1) / monthsRemaining);
      } else {
        requiredMonthly = remaining;
      }
    }

    return {
      id: r.id,
      name: r.name,
      target_minor: target,
      saved_minor: manualSaved,
      effective_saved_minor: effectiveSaved,
      remaining_minor: remaining,
      percent_complete: percentComplete,
      deadline_date: r.deadline_date,
      months_remaining: monthsRemaining,
      required_monthly_minor: requiredMonthly,
      linked_account_id: linked ? linked.id : null,
      linked_account_name: linked ? linked.name : null,
      currency: linked ? linked.currency : primaryCurrency,
      color: r.color,
      note: r.note,
      is_completed: Number(r.is_completed) === 1 || remaining === 0,
      created_at: r.created_at,
    };
  });
}

export async function createSavingsGoal(
  db: DB,
  userId: string,
  data: {
    name: string;
    target_minor: number;
    saved_minor: number;
    deadline_date?: string | null;
    linked_account_id?: string | null;
    color: string;
    note: string;
  }
): Promise<SavingsGoal> {
  if (data.linked_account_id) {
    const acc = await db.queryOne<{ id: string }>(
      'SELECT id FROM accounts WHERE id = ? AND user_id = ?',
      [data.linked_account_id, userId]
    );
    if (!acc) throw new Error('Linked account not found');
  }

  const id = crypto.randomUUID();
  const createdAt = new Date().toISOString();
  await db.execute(
    `INSERT INTO savings_goals (
      id, user_id, name, target_minor, saved_minor, deadline_date, linked_account_id, color, note, is_completed, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`,
    [
      id,
      userId,
      data.name,
      data.target_minor,
      data.saved_minor,
      data.deadline_date ?? null,
      data.linked_account_id ?? null,
      data.color,
      data.note,
      createdAt,
    ]
  );

  return (await listSavingsGoals(db, userId)).find((g) => g.id === id)!;
}

export async function contributeToGoal(
  db: DB,
  userId: string,
  goalId: string,
  deltaMinor: number
): Promise<SavingsGoal> {
  const goal = await db.queryOne<{
    id: string;
    saved_minor: number;
    target_minor: number;
    linked_account_id: string | null;
  }>('SELECT id, saved_minor, target_minor, linked_account_id FROM savings_goals WHERE id = ? AND user_id = ?', [
    goalId,
    userId,
  ]);
  if (!goal) throw new Error('Savings goal not found');
  if (goal.linked_account_id) {
    throw new Error('This goal tracks a linked account live balance; record a transfer into that account instead');
  }

  const nextSaved = Math.max(0, Number(goal.saved_minor) + deltaMinor);
  const completed = nextSaved >= Number(goal.target_minor) ? 1 : 0;
  await db.execute(
    'UPDATE savings_goals SET saved_minor = ?, is_completed = ? WHERE id = ? AND user_id = ?',
    [nextSaved, completed, goalId, userId]
  );

  return (await listSavingsGoals(db, userId)).find((g) => g.id === goalId)!;
}
