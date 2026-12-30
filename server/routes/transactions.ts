import { Router } from 'express';
import crypto from 'node:crypto';
import type { DB } from '../db/database.js';
import { createTransactionSchema, updateTransactionSchema } from '../../shared/schemas.js';
import { getTransactionById, queryTransactions } from '../services/ledger.js';
import { getAuthUserId } from '../middleware/auth.js';

export function createTransactionsRouter(db: DB): Router {
  const router = Router();

  router.get('/', async (req, res) => {
    const userId = getAuthUserId(req);
    const typeParam = req.query.type ? String(req.query.type) : undefined;
    const validType =
      typeParam === 'income' || typeParam === 'expense' || typeParam === 'transfer'
        ? typeParam
        : undefined;

    const result = await queryTransactions(db, userId, {
      search: req.query.search ? String(req.query.search) : undefined,
      accountId: req.query.accountId ? String(req.query.accountId) : undefined,
      categoryId: req.query.categoryId ? String(req.query.categoryId) : undefined,
      type: validType,
      from: req.query.from ? String(req.query.from) : undefined,
      to: req.query.to ? String(req.query.to) : undefined,
      page: req.query.page ? Number(req.query.page) : 1,
      pageSize: req.query.pageSize ? Number(req.query.pageSize) : 20,
    });

    res.json(result);
  });

  router.post('/', async (req, res) => {
    const userId = getAuthUserId(req);
    const parsed = createTransactionSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message ?? 'Invalid transaction data',
        fieldErrors: parsed.error.flatten().fieldErrors,
      });
      return;
    }

    const data = parsed.data;
    const sourceAcc = await db.queryOne<{ id: string; name: string }>(
      'SELECT id, name FROM accounts WHERE id = ? AND user_id = ?',
      [data.account_id, userId]
    );

    if (!sourceAcc) {
      res.status(404).json({ error: 'Selected account does not exist' });
      return;
    }

    const createdAt = new Date().toISOString();

    if (data.type === 'transfer') {
      const destAcc = await db.queryOne<{ id: string; name: string }>(
        'SELECT id, name FROM accounts WHERE id = ? AND user_id = ?',
        [data.to_account_id!, userId]
      );

      if (!destAcc) {
        res.status(404).json({ error: 'Destination account does not exist' });
        return;
      }

      const groupId = crypto.randomUUID();
      const outId = crypto.randomUUID();
      const inId = crypto.randomUUID();
      const label = data.merchant || `Transfer: ${sourceAcc.name} to ${destAcc.name}`;

      await db.withTransaction(async (tx) => {
        await tx.execute(
          `INSERT INTO transactions (
            id, user_id, account_id, category_id, type, amount_minor, date, merchant, note,
            transfer_group_id, transfer_direction, is_refund, import_batch_id, created_at
          ) VALUES (?, ?, ?, NULL, 'transfer', ?, ?, ?, ?, ?, 'out', 0, NULL, ?)`,
          [outId, userId, sourceAcc.id, data.amount_minor, data.date, label, data.note, groupId, createdAt]
        );
        await tx.execute(
          `INSERT INTO transactions (
            id, user_id, account_id, category_id, type, amount_minor, date, merchant, note,
            transfer_group_id, transfer_direction, is_refund, import_batch_id, created_at
          ) VALUES (?, ?, ?, NULL, 'transfer', ?, ?, ?, ?, ?, 'in', 0, NULL, ?)`,
          [inId, userId, destAcc.id, data.amount_minor, data.date, label, data.note, groupId, createdAt]
        );
      });

      const [outTx, inTx] = await Promise.all([
        getTransactionById(db, userId, outId),
        getTransactionById(db, userId, inId),
      ]);
      res.status(201).json({ transaction: outTx, linked: inTx });
      return;
    }

    let categoryId: string | null = data.category_id ?? null;
    if (categoryId) {
      const cat = await db.queryOne<{ id: string; type: 'income' | 'expense' }>(
        'SELECT id, type FROM categories WHERE id = ? AND user_id = ?',
        [categoryId, userId]
      );
      if (!cat) {
        res.status(404).json({ error: 'Selected category does not exist' });
        return;
      }
      if (cat.type !== data.type) {
        res.status(400).json({
          error: `Category type (${cat.type}) does not match transaction type (${data.type})`,
        });
        return;
      }
    } else {
      categoryId = null;
    }

    const id = crypto.randomUUID();
    await db.execute(
      `INSERT INTO transactions (
        id, user_id, account_id, category_id, type, amount_minor, date, merchant, note,
        transfer_group_id, transfer_direction, is_refund, import_batch_id, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, NULL, ?)`,
      [
        id,
        userId,
        data.account_id,
        categoryId,
        data.type,
        data.amount_minor,
        data.date,
        data.merchant || (data.type === 'income' ? 'Income' : 'Expense'),
        data.note,
        data.type === 'expense' && data.is_refund ? 1 : 0,
        createdAt,
      ]
    );

    const created = await getTransactionById(db, userId, id);
    res.status(201).json({ transaction: created });
  });

  router.patch('/:id', async (req, res) => {
    const userId = getAuthUserId(req);
    const id = String(req.params.id);
    const existing = await db.queryOne<{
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
    }>('SELECT * FROM transactions WHERE id = ? AND user_id = ?', [id, userId]);

    if (!existing) {
      res.status(404).json({ error: 'Transaction not found' });
      return;
    }

    const parsed = updateTransactionSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message ?? 'Invalid transaction update',
        fieldErrors: parsed.error.flatten().fieldErrors,
      });
      return;
    }

    const data = parsed.data;

    if (existing.type === 'transfer' && existing.transfer_group_id) {
      const legs = await db.query<{
        id: string;
        account_id: string;
        transfer_direction: 'out' | 'in';
      }>(
        'SELECT id, account_id, transfer_direction FROM transactions WHERE transfer_group_id = ? AND user_id = ?',
        [existing.transfer_group_id, userId]
      );

      const outLeg = legs.find((l) => l.transfer_direction === 'out');
      const inLeg = legs.find((l) => l.transfer_direction === 'in');
      if (!outLeg || !inLeg) {
        res.status(500).json({ error: 'Linked transfer pair is incomplete' });
        return;
      }

      const nextFromId =
        data.account_id !== undefined
          ? existing.transfer_direction === 'out'
            ? data.account_id
            : outLeg.account_id
          : outLeg.account_id;
      const nextToId =
        data.to_account_id !== undefined && data.to_account_id !== null
          ? data.to_account_id
          : existing.transfer_direction === 'in' && data.account_id !== undefined
            ? data.account_id
            : inLeg.account_id;

      if (nextFromId === nextToId) {
        res.status(400).json({ error: 'Source and destination accounts must be different' });
        return;
      }

      const [ownedFrom, ownedTo] = await Promise.all([
        db.queryOne<{ id: string }>('SELECT id FROM accounts WHERE id = ? AND user_id = ?', [
          nextFromId,
          userId,
        ]),
        db.queryOne<{ id: string }>('SELECT id FROM accounts WHERE id = ? AND user_id = ?', [
          nextToId,
          userId,
        ]),
      ]);
      if (!ownedFrom || !ownedTo) {
        res.status(404).json({ error: 'Referenced account not found' });
        return;
      }

      const nextAmount = data.amount_minor ?? Number(existing.amount_minor);
      const nextDate = data.date ?? existing.date;
      const nextMerchant = data.merchant ?? existing.merchant;
      const nextNote = data.note ?? existing.note;

      await db.withTransaction(async (tx) => {
        await tx.execute(
          `UPDATE transactions
           SET account_id = ?, amount_minor = ?, date = ?, merchant = ?, note = ?
           WHERE id = ? AND user_id = ?`,
          [nextFromId, nextAmount, nextDate, nextMerchant, nextNote, outLeg.id, userId]
        );
        await tx.execute(
          `UPDATE transactions
           SET account_id = ?, amount_minor = ?, date = ?, merchant = ?, note = ?
           WHERE id = ? AND user_id = ?`,
          [nextToId, nextAmount, nextDate, nextMerchant, nextNote, inLeg.id, userId]
        );
      });

      const updated = await getTransactionById(db, userId, id);
      res.json({ transaction: updated });
      return;
    }

    const nextType = data.type && data.type !== 'transfer' ? data.type : existing.type;
    const nextAccountId = data.account_id ?? existing.account_id;
    const nextCategoryId =
      data.category_id !== undefined ? data.category_id : existing.category_id;
    const nextAmount = data.amount_minor ?? Number(existing.amount_minor);
    const nextDate = data.date ?? existing.date;
    const nextMerchant = data.merchant ?? existing.merchant;
    const nextNote = data.note ?? existing.note;
    const nextIsRefund =
      nextType === 'expense'
        ? (data.is_refund !== undefined ? data.is_refund : Number(existing.is_refund) === 1)
          ? 1
          : 0
        : 0;

    const ownedAcc = await db.queryOne<{ id: string }>(
      'SELECT id FROM accounts WHERE id = ? AND user_id = ?',
      [nextAccountId, userId]
    );
    if (!ownedAcc) {
      res.status(404).json({ error: 'Selected account does not exist' });
      return;
    }

    if (nextCategoryId) {
      const cat = await db.queryOne<{ id: string; type: 'income' | 'expense' }>(
        'SELECT id, type FROM categories WHERE id = ? AND user_id = ?',
        [nextCategoryId, userId]
      );
      if (!cat) {
        res.status(404).json({ error: 'Selected category does not exist' });
        return;
      }
      if (cat.type !== nextType) {
        res.status(400).json({
          error: `Category type (${cat.type}) does not match transaction type (${nextType})`,
        });
        return;
      }
    }

    await db.execute(
      `UPDATE transactions
       SET account_id = ?, category_id = ?, type = ?, amount_minor = ?, date = ?, merchant = ?, note = ?, is_refund = ?
       WHERE id = ? AND user_id = ?`,
      [
        nextAccountId,
        nextCategoryId,
        nextType,
        nextAmount,
        nextDate,
        nextMerchant,
        nextNote,
        nextIsRefund,
        id,
        userId,
      ]
    );

    const updated = await getTransactionById(db, userId, id);
    res.json({ transaction: updated });
  });

  router.delete('/:id', async (req, res) => {
    const userId = getAuthUserId(req);
    const id = String(req.params.id);
    const existing = await db.queryOne<{ id: string; transfer_group_id: string | null }>(
      'SELECT id, transfer_group_id FROM transactions WHERE id = ? AND user_id = ?',
      [id, userId]
    );

    if (!existing) {
      res.status(404).json({ error: 'Transaction not found' });
      return;
    }

    let deletedCount = 0;
    await db.withTransaction(async (tx) => {
      if (existing.transfer_group_id) {
        const result = await tx.execute(
          'DELETE FROM transactions WHERE transfer_group_id = ? AND user_id = ?',
          [existing.transfer_group_id, userId]
        );
        deletedCount = result.affectedRows;
      } else {
        const result = await tx.execute(
          'DELETE FROM transactions WHERE id = ? AND user_id = ?',
          [id, userId]
        );
        deletedCount = result.affectedRows;
      }
    });

    res.json({ deleted: true, deleted_count: deletedCount });
  });

  return router;
}
