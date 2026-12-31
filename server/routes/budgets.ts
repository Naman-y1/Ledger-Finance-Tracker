import { Router } from 'express';
import crypto from 'node:crypto';
import type { DB } from '../db/database.js';
import type { CalendarSystem } from '../../shared/types.js';
import { getCurrentMonth, isValidMonthString } from '../../shared/dates.js';
import { getCurrentBsMonth, isValidBsMonthString } from '../../shared/bsCalendar.js';
import { upsertBudgetSchema } from '../../shared/schemas.js';
import { getBudgetsForMonth, shiftPeriodMonth } from '../services/ledger.js';
import { getAuthUserId } from '../middleware/auth.js';

function validateCalendarMonth(month: string, calendar: CalendarSystem): boolean {
  return calendar === 'bs' ? isValidBsMonthString(month) : isValidMonthString(month);
}

export function createBudgetsRouter(db: DB): Router {
  const router = Router();

  router.get('/', async (req, res) => {
    const userId = getAuthUserId(req);
    const calendar: CalendarSystem = req.query.calendar === 'bs' ? 'bs' : 'ad';
    const monthParam = req.query.month
      ? String(req.query.month)
      : calendar === 'bs'
        ? getCurrentBsMonth()
        : getCurrentMonth();

    if (!validateCalendarMonth(monthParam, calendar)) {
      res.status(400).json({ error: 'Invalid month parameter. Expected YYYY-MM.' });
      return;
    }
    res.json(await getBudgetsForMonth(db, userId, monthParam, calendar));
  });

  router.put('/', async (req, res) => {
    const userId = getAuthUserId(req);
    const calendar: CalendarSystem = req.body?.calendar === 'bs' ? 'bs' : 'ad';
    const parsed = upsertBudgetSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message ?? 'Invalid budget data',
        fieldErrors: parsed.error.flatten().fieldErrors,
      });
      return;
    }

    const { category_id, month, limit_minor, rollover_enabled } = parsed.data;
    const cat = await db.queryOne<{ id: string }>(
      "SELECT id FROM categories WHERE id = ? AND user_id = ? AND type = 'expense'",
      [category_id, userId]
    );

    if (!cat) {
      res.status(404).json({ error: 'Budget must reference one of your expense categories' });
      return;
    }

    const existing = await db.queryOne<{ id: string }>(
      'SELECT id FROM budgets WHERE user_id = ? AND category_id = ? AND month = ?',
      [userId, category_id, month]
    );

    if (existing) {
      await db.execute(
        'UPDATE budgets SET limit_minor = ?, rollover_enabled = ? WHERE id = ? AND user_id = ?',
        [limit_minor, rollover_enabled ? 1 : 0, existing.id, userId]
      );
    } else {
      await db.execute(
        'INSERT INTO budgets (id, user_id, category_id, month, limit_minor, rollover_enabled) VALUES (?, ?, ?, ?, ?, ?)',
        [crypto.randomUUID(), userId, category_id, month, limit_minor, rollover_enabled ? 1 : 0]
      );
    }

    res.json(await getBudgetsForMonth(db, userId, month, calendar));
  });

  router.post('/copy-previous', async (req, res) => {
    const userId = getAuthUserId(req);
    const calendar: CalendarSystem = req.body?.calendar === 'bs' ? 'bs' : 'ad';
    const monthParam = req.body?.month
      ? String(req.body.month)
      : calendar === 'bs'
        ? getCurrentBsMonth()
        : getCurrentMonth();

    if (!validateCalendarMonth(monthParam, calendar)) {
      res.status(400).json({ error: 'Invalid month parameter. Expected YYYY-MM.' });
      return;
    }
    const prevMonth = shiftPeriodMonth(monthParam, -1, calendar);
    const prevBudgets = await db.query<{
      category_id: string;
      limit_minor: number;
      rollover_enabled: number;
    }>(
      'SELECT category_id, limit_minor, rollover_enabled FROM budgets WHERE user_id = ? AND month = ?',
      [userId, prevMonth]
    );

    let copied = 0;
    await db.withTransaction(async (tx) => {
      for (const b of prevBudgets) {
        await tx.execute(
          `INSERT INTO budgets (id, user_id, category_id, month, limit_minor, rollover_enabled)
           VALUES (?, ?, ?, ?, ?, ?)
           ON DUPLICATE KEY UPDATE
             limit_minor = VALUES(limit_minor),
             rollover_enabled = VALUES(rollover_enabled)`,
          [crypto.randomUUID(), userId, b.category_id, monthParam, b.limit_minor, b.rollover_enabled]
        );
        copied += 1;
      }
    });

    res.json({ copied, budgets: await getBudgetsForMonth(db, userId, monthParam, calendar) });
  });

  router.delete('/:id', async (req, res) => {
    const userId = getAuthUserId(req);
    const id = String(req.params.id);
    const result = await db.execute(
      'DELETE FROM budgets WHERE id = ? AND user_id = ?',
      [id, userId]
    );
    if (result.affectedRows === 0) {
      res.status(404).json({ error: 'Budget not found' });
      return;
    }
    res.json({ deleted: true });
  });

  return router;
}
