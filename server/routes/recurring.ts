import { Router } from 'express';
import crypto from 'node:crypto';
import type { DB } from '../db/database.js';
import {
  approvePendingRecurringSchema,
  createRecurringRuleSchema,
  dateStringSchema,
  runRecurringSchema,
  updateRecurringRuleSchema,
} from '../../shared/schemas.js';
import { getTodayDate } from '../../shared/dates.js';
import { getAuthUserId } from '../middleware/auth.js';
import { sendRouteError } from '../services/errors.js';
import {
  addDaysToDate,
  approvePendingOccurrence,
  computeInitialDueDate,
  listPendingRecurringItems,
  listRecurringRules,
  processDueRecurringRules,
  skipPendingOccurrence,
} from '../services/recurring.js';

function validateRecurringHorizon(dateStr: string): string | null {
  const parsed = dateStringSchema.safeParse(dateStr);
  if (!parsed.success) return null;
  const maxAllowed = addDaysToDate(getTodayDate(), 366);
  if (parsed.data > maxAllowed) return null;
  return parsed.data;
}

export function createRecurringRouter(db: DB): Router {
  const router = Router();

  router.get('/', async (req, res) => {
    const userId = getAuthUserId(req);
    let asOf = getTodayDate();
    if (req.query.asOf !== undefined && String(req.query.asOf).trim() !== '') {
      const valid = validateRecurringHorizon(String(req.query.asOf).trim());
      if (!valid) {
        res.status(400).json({ error: 'Invalid asOf date (expected YYYY-MM-DD within 1 year)' });
        return;
      }
      asOf = valid;
    }
    await processDueRecurringRules(db, userId, asOf);
    const [rules, pending] = await Promise.all([
      listRecurringRules(db, userId),
      listPendingRecurringItems(db, userId),
    ]);
    res.json({ rules, pending });
  });

  router.post('/run', async (req, res) => {
    const userId = getAuthUserId(req);
    const parsed = runRecurringSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid upToDate' });
      return;
    }
    let upToDate = getTodayDate();
    if (parsed.data.upToDate) {
      const valid = validateRecurringHorizon(parsed.data.upToDate);
      if (!valid) {
        res.status(400).json({ error: 'upToDate cannot be more than 1 year in the future' });
        return;
      }
      upToDate = valid;
    }
    const stats = await processDueRecurringRules(db, userId, upToDate);
    const [rules, pending] = await Promise.all([
      listRecurringRules(db, userId),
      listPendingRecurringItems(db, userId),
    ]);
    res.json({ ...stats, rules, pending });
  });

  router.post('/', async (req, res) => {
    const userId = getAuthUserId(req);
    const parsed = createRecurringRuleSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message ?? 'Invalid recurring rule',
        fieldErrors: parsed.error.flatten().fieldErrors,
      });
      return;
    }

    const data = parsed.data;
    const acc = await db.queryOne<{ id: string }>(
      'SELECT id FROM accounts WHERE id = ? AND user_id = ?',
      [data.account_id, userId]
    );
    if (!acc) {
      res.status(404).json({ error: 'Selected account not found' });
      return;
    }

    if (data.type === 'transfer') {
      const dest = await db.queryOne<{ id: string }>(
        'SELECT id FROM accounts WHERE id = ? AND user_id = ?',
        [data.to_account_id!, userId]
      );
      if (!dest) {
        res.status(404).json({ error: 'Destination account not found' });
        return;
      }
    }

    if (data.category_id && data.type !== 'transfer') {
      const cat = await db.queryOne<{ id: string; type: string }>(
        'SELECT id, type FROM categories WHERE id = ? AND user_id = ?',
        [data.category_id, userId]
      );
      if (!cat) {
        res.status(404).json({ error: 'Selected category not found' });
        return;
      }
      if (cat.type !== data.type) {
        res.status(400).json({ error: 'Category type does not match recurring transaction type' });
        return;
      }
    }

    const id = crypto.randomUUID();
    const createdAt = new Date().toISOString();
    const nextDueDate = computeInitialDueDate({
      start_date: data.start_date,
      frequency: data.frequency,
      day_of_month: data.day_of_month ?? null,
      is_last_day_of_month: data.is_last_day_of_month,
      day_of_week: data.day_of_week ?? null,
    });

    await db.execute(
      `INSERT INTO recurring_rules (
        id, user_id, name, type, account_id, to_account_id, category_id, amount_minor,
        merchant, note, frequency, interval_count, day_of_month, is_last_day_of_month,
        day_of_week, start_date, end_date, next_due_date, post_mode, is_active, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        userId,
        data.name,
        data.type,
        data.account_id,
        data.type === 'transfer' ? data.to_account_id ?? null : null,
        data.type === 'transfer' ? null : data.category_id ?? null,
        data.amount_minor,
        data.merchant || data.name,
        data.note,
        data.frequency,
        data.interval_count,
        data.day_of_month ?? null,
        data.is_last_day_of_month ? 1 : 0,
        data.day_of_week ?? null,
        data.start_date,
        data.end_date ?? null,
        nextDueDate,
        data.post_mode,
        data.is_active ? 1 : 0,
        createdAt,
      ]
    );

    const created = (await listRecurringRules(db, userId)).find((r) => r.id === id);
    res.status(201).json(created);
  });

  router.patch('/:id', async (req, res) => {
    const userId = getAuthUserId(req);
    const id = String(req.params.id);
    const existing = await db.queryOne<{ id: string }>(
      'SELECT id FROM recurring_rules WHERE id = ? AND user_id = ?',
      [id, userId]
    );
    if (!existing) {
      res.status(404).json({ error: 'Recurring rule not found' });
      return;
    }

    const parsed = updateRecurringRuleSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid update' });
      return;
    }

    if (parsed.data.category_id) {
      const cat = await db.queryOne<{ id: string }>(
        'SELECT id FROM categories WHERE id = ? AND user_id = ?',
        [parsed.data.category_id, userId]
      );
      if (!cat) {
        res.status(404).json({ error: 'Selected category not found' });
        return;
      }
    }

    const updates: string[] = [];
    const values: (string | number | null)[] = [];
    const d = parsed.data;
    if (d.name !== undefined) {
      updates.push('name = ?');
      values.push(d.name);
    }
    if (d.amount_minor !== undefined) {
      updates.push('amount_minor = ?');
      values.push(d.amount_minor);
    }
    if (d.merchant !== undefined) {
      updates.push('merchant = ?');
      values.push(d.merchant);
    }
    if (d.note !== undefined) {
      updates.push('note = ?');
      values.push(d.note);
    }
    if (d.category_id !== undefined) {
      updates.push('category_id = ?');
      values.push(d.category_id);
    }
    if (d.post_mode !== undefined) {
      updates.push('post_mode = ?');
      values.push(d.post_mode);
    }
    if (d.is_active !== undefined) {
      updates.push('is_active = ?');
      values.push(d.is_active ? 1 : 0);
    }
    if (d.next_due_date !== undefined) {
      updates.push('next_due_date = ?');
      values.push(d.next_due_date);
    }
    if (d.end_date !== undefined) {
      updates.push('end_date = ?');
      values.push(d.end_date);
    }

    if (updates.length > 0) {
      values.push(id, userId);
      await db.execute(
        `UPDATE recurring_rules SET ${updates.join(', ')} WHERE id = ? AND user_id = ?`,
        values
      );
    }

    const updated = (await listRecurringRules(db, userId)).find((r) => r.id === id);
    res.json(updated);
  });

  router.delete('/:id', async (req, res) => {
    const userId = getAuthUserId(req);
    const resDel = await db.execute(
      'DELETE FROM recurring_rules WHERE id = ? AND user_id = ?',
      [String(req.params.id), userId]
    );
    if (resDel.affectedRows === 0) {
      res.status(404).json({ error: 'Recurring rule not found' });
      return;
    }
    res.json({ deleted: true });
  });

  router.post('/pending/:id/approve', async (req, res) => {
    const userId = getAuthUserId(req);
    const parsed = approvePendingRecurringSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid approval payload' });
      return;
    }

    try {
      const result = await approvePendingOccurrence(
        db,
        userId,
        String(req.params.id),
        parsed.data
      );
      res.status(201).json(result);
    } catch (err) {
      sendRouteError(res, err, 'Approval failed');
    }
  });

  router.post('/pending/:id/skip', async (req, res) => {
    const userId = getAuthUserId(req);
    const ok = await skipPendingOccurrence(db, userId, String(req.params.id));
    if (!ok) {
      res.status(404).json({ error: 'Pending recurring item not found' });
      return;
    }
    res.json({ skipped: true });
  });

  return router;
}
