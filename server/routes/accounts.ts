import { Router } from 'express';
import crypto from 'node:crypto';
import type { DB } from '../db/database.js';
import { createAccountSchema, updateAccountSchema } from '../../shared/schemas.js';
import { getAccountsWithBalances } from '../services/ledger.js';
import { getAuthUserId } from '../middleware/auth.js';

export function createAccountsRouter(db: DB): Router {
  const router = Router();

  router.get('/', async (req, res) => {
    const userId = getAuthUserId(req);
    const includeArchived = req.query.includeArchived !== 'false';
    const accounts = await getAccountsWithBalances(db, userId, includeArchived);
    res.json({ items: accounts });
  });

  router.post('/', async (req, res) => {
    const userId = getAuthUserId(req);
    const parsed = createAccountSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message ?? 'Invalid account data',
        fieldErrors: parsed.error.flatten().fieldErrors,
      });
      return;
    }

    const id = crypto.randomUUID();
    const createdAt = new Date().toISOString();
    const { name, type, currency, initial_balance_minor } = parsed.data;

    await db.execute(
      `INSERT INTO accounts (id, user_id, name, type, currency, initial_balance_minor, is_archived, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 0, ?)`,
      [id, userId, name, type, currency, initial_balance_minor, createdAt]
    );

    const created = (await getAccountsWithBalances(db, userId, true)).find((a) => a.id === id);
    res.status(201).json(created);
  });

  router.patch('/:id', async (req, res) => {
    const userId = getAuthUserId(req);
    const id = String(req.params.id);
    const existing = await db.queryOne<{ id: string }>(
      'SELECT id FROM accounts WHERE id = ? AND user_id = ?',
      [id, userId]
    );
    if (!existing) {
      res.status(404).json({ error: 'Account not found' });
      return;
    }

    const parsed = updateAccountSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message ?? 'Invalid account update',
        fieldErrors: parsed.error.flatten().fieldErrors,
      });
      return;
    }

    const updates: string[] = [];
    const values: (string | number)[] = [];

    if (parsed.data.name !== undefined) {
      updates.push('name = ?');
      values.push(parsed.data.name);
    }
    if (parsed.data.type !== undefined) {
      updates.push('type = ?');
      values.push(parsed.data.type);
    }
    if (parsed.data.currency !== undefined) {
      updates.push('currency = ?');
      values.push(parsed.data.currency);
    }
    if (parsed.data.initial_balance_minor !== undefined) {
      updates.push('initial_balance_minor = ?');
      values.push(parsed.data.initial_balance_minor);
    }
    if (parsed.data.is_archived !== undefined) {
      updates.push('is_archived = ?');
      values.push(parsed.data.is_archived ? 1 : 0);
    }

    if (updates.length > 0) {
      values.push(id, userId);
      await db.execute(
        `UPDATE accounts SET ${updates.join(', ')} WHERE id = ? AND user_id = ?`,
        values
      );
    }

    const updated = (await getAccountsWithBalances(db, userId, true)).find((a) => a.id === id);
    res.json(updated);
  });

  return router;
}
