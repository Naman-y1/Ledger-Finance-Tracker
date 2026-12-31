import { Router } from 'express';
import type { DB } from '../db/database.js';
import {
  contributeGoalSchema,
  createGoalSchema,
  updateGoalSchema,
} from '../../shared/schemas.js';
import { getAuthUserId } from '../middleware/auth.js';
import {
  contributeToGoal,
  createSavingsGoal,
  listSavingsGoals,
} from '../services/goals.js';

export function createGoalsRouter(db: DB): Router {
  const router = Router();

  router.get('/', async (req, res) => {
    const userId = getAuthUserId(req);
    res.json({ items: await listSavingsGoals(db, userId) });
  });

  router.post('/', async (req, res) => {
    const userId = getAuthUserId(req);
    const parsed = createGoalSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message ?? 'Invalid goal data',
        fieldErrors: parsed.error.flatten().fieldErrors,
      });
      return;
    }

    try {
      const created = await createSavingsGoal(db, userId, parsed.data);
      res.status(201).json(created);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to create goal';
      res.status(msg.includes('not found') ? 404 : 400).json({ error: msg });
    }
  });

  router.patch('/:id', async (req, res) => {
    const userId = getAuthUserId(req);
    const id = String(req.params.id);
    const existing = await db.queryOne<{ id: string }>(
      'SELECT id FROM savings_goals WHERE id = ? AND user_id = ?',
      [id, userId]
    );
    if (!existing) {
      res.status(404).json({ error: 'Savings goal not found' });
      return;
    }

    const parsed = updateGoalSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid goal update' });
      return;
    }

    const d = parsed.data;
    if (d.linked_account_id) {
      const acc = await db.queryOne<{ id: string }>(
        'SELECT id FROM accounts WHERE id = ? AND user_id = ?',
        [d.linked_account_id, userId]
      );
      if (!acc) {
        res.status(404).json({ error: 'Linked account not found' });
        return;
      }
    }

    const updates: string[] = [];
    const values: (string | number | null)[] = [];
    if (d.name !== undefined) {
      updates.push('name = ?');
      values.push(d.name);
    }
    if (d.target_minor !== undefined) {
      updates.push('target_minor = ?');
      values.push(d.target_minor);
    }
    if (d.saved_minor !== undefined) {
      updates.push('saved_minor = ?');
      values.push(d.saved_minor);
    }
    if (d.deadline_date !== undefined) {
      updates.push('deadline_date = ?');
      values.push(d.deadline_date);
    }
    if (d.linked_account_id !== undefined) {
      updates.push('linked_account_id = ?');
      values.push(d.linked_account_id);
    }
    if (d.color !== undefined) {
      updates.push('color = ?');
      values.push(d.color);
    }
    if (d.note !== undefined) {
      updates.push('note = ?');
      values.push(d.note);
    }
    if (d.is_completed !== undefined) {
      updates.push('is_completed = ?');
      values.push(d.is_completed ? 1 : 0);
    }

    if (updates.length > 0) {
      values.push(id, userId);
      await db.execute(
        `UPDATE savings_goals SET ${updates.join(', ')} WHERE id = ? AND user_id = ?`,
        values
      );
    }

    const updated = (await listSavingsGoals(db, userId)).find((g) => g.id === id);
    res.json(updated);
  });

  router.post('/:id/contribute', async (req, res) => {
    const userId = getAuthUserId(req);
    const parsed = contributeGoalSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid contribution' });
      return;
    }

    try {
      const updated = await contributeToGoal(
        db,
        userId,
        String(req.params.id),
        parsed.data.delta_minor
      );
      res.json(updated);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Contribution failed';
      res.status(msg.includes('not found') ? 404 : 400).json({ error: msg });
    }
  });

  router.delete('/:id', async (req, res) => {
    const userId = getAuthUserId(req);
    const resDel = await db.execute(
      'DELETE FROM savings_goals WHERE id = ? AND user_id = ?',
      [String(req.params.id), userId]
    );
    if (resDel.affectedRows === 0) {
      res.status(404).json({ error: 'Savings goal not found' });
      return;
    }
    res.json({ deleted: true });
  });

  return router;
}
