import { Router } from 'express';
import crypto from 'node:crypto';
import type { DB } from '../db/database.js';
import {
  createCategorySchema,
  deleteCategoryOptionsSchema,
  updateCategorySchema,
} from '../../shared/schemas.js';
import { getCategoriesWithUsage } from '../services/ledger.js';
import { getAuthUserId } from '../middleware/auth.js';

export function createCategoriesRouter(db: DB): Router {
  const router = Router();

  router.get('/', async (req, res) => {
    const userId = getAuthUserId(req);
    res.json({ items: await getCategoriesWithUsage(db, userId) });
  });

  router.post('/', async (req, res) => {
    const userId = getAuthUserId(req);
    const parsed = createCategorySchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message ?? 'Invalid category data',
        fieldErrors: parsed.error.flatten().fieldErrors,
      });
      return;
    }

    const id = crypto.randomUUID();
    const { name, type, color, icon } = parsed.data;
    await db.execute(
      'INSERT INTO categories (id, user_id, name, type, color, icon) VALUES (?, ?, ?, ?, ?, ?)',
      [id, userId, name, type, color, icon]
    );

    const created = (await getCategoriesWithUsage(db, userId)).find((c) => c.id === id);
    res.status(201).json(created);
  });

  router.patch('/:id', async (req, res) => {
    const userId = getAuthUserId(req);
    const id = String(req.params.id);
    const existing = await db.queryOne<{ id: string }>(
      'SELECT id FROM categories WHERE id = ? AND user_id = ?',
      [id, userId]
    );
    if (!existing) {
      res.status(404).json({ error: 'Category not found' });
      return;
    }

    const parsed = updateCategorySchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message ?? 'Invalid category update',
        fieldErrors: parsed.error.flatten().fieldErrors,
      });
      return;
    }

    const updates: string[] = [];
    const values: string[] = [];
    if (parsed.data.name !== undefined) {
      updates.push('name = ?');
      values.push(parsed.data.name);
    }
    if (parsed.data.color !== undefined) {
      updates.push('color = ?');
      values.push(parsed.data.color);
    }
    if (parsed.data.icon !== undefined) {
      updates.push('icon = ?');
      values.push(parsed.data.icon);
    }

    if (updates.length > 0) {
      values.push(id, userId);
      await db.execute(
        `UPDATE categories SET ${updates.join(', ')} WHERE id = ? AND user_id = ?`,
        values
      );
    }

    const updated = (await getCategoriesWithUsage(db, userId)).find((c) => c.id === id);
    res.json(updated);
  });

  router.delete('/:id', async (req, res) => {
    const userId = getAuthUserId(req);
    const id = String(req.params.id);
    const existing = await db.queryOne<{ id: string; type: 'income' | 'expense' }>(
      'SELECT id, type FROM categories WHERE id = ? AND user_id = ?',
      [id, userId]
    );

    if (!existing) {
      res.status(404).json({ error: 'Category not found' });
      return;
    }

    const parsedDelete = deleteCategoryOptionsSchema.safeParse({
      mode: req.query.mode ?? req.body?.mode ?? 'uncategorize',
      targetCategoryId: req.query.targetCategoryId ?? req.body?.targetCategoryId ?? null,
    });
    if (!parsedDelete.success) {
      res.status(400).json({
        error: parsedDelete.error.issues[0]?.message ?? 'Invalid category deletion options',
      });
      return;
    }

    const mode = parsedDelete.data.mode;
    const targetCategoryId = parsedDelete.data.targetCategoryId ?? null;

    if (mode === 'reassign') {
      if (!targetCategoryId || targetCategoryId === id) {
        res.status(400).json({ error: 'Choose a different target category for reassignment' });
        return;
      }
      const target = await db.queryOne<{ id: string; type: 'income' | 'expense' }>(
        'SELECT id, type FROM categories WHERE id = ? AND user_id = ?',
        [targetCategoryId, userId]
      );
      if (!target) {
        res.status(404).json({ error: 'Target category not found' });
        return;
      }
      if (target.type !== existing.type) {
        res.status(400).json({ error: 'Target category must have the same type (income or expense)' });
        return;
      }
    }

    let affectedTransactions = 0;

    await db.withTransaction(async (tx) => {
      if (mode === 'reassign' && targetCategoryId) {
        const updateRes = await tx.execute(
          'UPDATE transactions SET category_id = ? WHERE category_id = ? AND user_id = ?',
          [targetCategoryId, id, userId]
        );
        affectedTransactions = updateRes.affectedRows;
        await tx.execute(
          'UPDATE transaction_splits SET category_id = ? WHERE category_id = ? AND user_id = ?',
          [targetCategoryId, id, userId]
        );
        await tx.execute(
          'UPDATE recurring_rules SET category_id = ? WHERE category_id = ? AND user_id = ?',
          [targetCategoryId, id, userId]
        );
        await tx.execute(
          'UPDATE categorization_rules SET category_id = ? WHERE category_id = ? AND user_id = ?',
          [targetCategoryId, id, userId]
        );
      } else {
        const updateRes = await tx.execute(
          'UPDATE transactions SET category_id = NULL WHERE category_id = ? AND user_id = ?',
          [id, userId]
        );
        affectedTransactions = updateRes.affectedRows;
      }

      await tx.execute('DELETE FROM budgets WHERE category_id = ? AND user_id = ?', [id, userId]);
      await tx.execute('DELETE FROM categories WHERE id = ? AND user_id = ?', [id, userId]);
    });

    res.json({
      deleted: true,
      mode,
      reassigned_to: mode === 'reassign' ? targetCategoryId : null,
      affected_transactions: affectedTransactions,
    });
  });

  return router;
}
