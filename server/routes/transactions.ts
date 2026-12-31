import { Router } from 'express';
import crypto from 'node:crypto';
import type { DB } from '../db/database.js';
import type { ReconciliationStatus, ReimbursementStatus } from '../../shared/types.js';
import {
  bulkUpdateTransactionsSchema,
  createTransactionSchema,
  reconcileFinishSchema,
  updateTransactionSchema,
} from '../../shared/schemas.js';
import { getTransactionById, queryTransactions } from '../services/ledger.js';
import { deleteReceiptFilesForTransactions } from '../services/receipts.js';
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

    const reconParam = req.query.reconciliationStatus
      ? String(req.query.reconciliationStatus)
      : undefined;
    const validRecon =
      reconParam === 'uncleared' || reconParam === 'cleared' || reconParam === 'reconciled'
        ? (reconParam as ReconciliationStatus)
        : undefined;

    const reimbParam = req.query.reimbursementStatus
      ? String(req.query.reimbursementStatus)
      : undefined;
    const validReimb =
      reimbParam === 'none' || reimbParam === 'owed' || reimbParam === 'settled'
        ? (reimbParam as ReimbursementStatus)
        : undefined;

    const result = await queryTransactions(db, userId, {
      search: req.query.search ? String(req.query.search) : undefined,
      accountId: req.query.accountId ? String(req.query.accountId) : undefined,
      categoryId: req.query.categoryId ? String(req.query.categoryId) : undefined,
      type: validType,
      from: req.query.from ? String(req.query.from) : undefined,
      to: req.query.to ? String(req.query.to) : undefined,
      reconciliationStatus: validRecon,
      reimbursementStatus: validReimb,
      tag: req.query.tag ? String(req.query.tag) : undefined,
      page: req.query.page ? Number(req.query.page) : 1,
      pageSize: req.query.pageSize ? Number(req.query.pageSize) : 20,
    });

    res.json(result);
  });

  // Bulk Edit & Multi-Select Operations (categorize, tag, mark reviewed/cleared, reimbursement, delete)
  router.post('/bulk', async (req, res) => {
    const userId = getAuthUserId(req);
    const parsed = bulkUpdateTransactionsSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message ?? 'Invalid bulk action',
      });
      return;
    }

    const { ids, action, category_id, tag, reconciliation_status, reimbursement_status } =
      parsed.data;

    const placeholders = ids.map(() => '?').join(', ');
    const ownedRows = await db.query<{
      id: string;
      type: string;
      transfer_group_id: string | null;
      tags_json: string | null;
    }>(
      `SELECT id, type, transfer_group_id, tags_json
       FROM transactions
       WHERE user_id = ? AND id IN (${placeholders})`,
      [userId, ...ids]
    );

    if (ownedRows.length === 0) {
      res.status(404).json({ error: 'No matching transactions found' });
      return;
    }

    if (action === 'categorize') {
      if (category_id) {
        const cat = await db.queryOne<{ id: string; type: string }>(
          'SELECT id, type FROM categories WHERE id = ? AND user_id = ?',
          [category_id, userId]
        );
        if (!cat) {
          res.status(404).json({ error: 'Selected category not found' });
          return;
        }
        let updated = 0;
        await db.withTransaction(async (tx) => {
          for (const row of ownedRows) {
            if (row.type === cat.type) {
              await tx.execute('DELETE FROM transaction_splits WHERE transaction_id = ? AND user_id = ?', [
                row.id,
                userId,
              ]);
              const r = await tx.execute(
                'UPDATE transactions SET category_id = ? WHERE id = ? AND user_id = ?',
                [category_id, row.id, userId]
              );
              updated += r.affectedRows;
            }
          }
        });
        res.json({ action, updated });
        return;
      }

      let updated = 0;
      await db.withTransaction(async (tx) => {
        for (const row of ownedRows) {
          if (row.type !== 'transfer') {
            await tx.execute('DELETE FROM transaction_splits WHERE transaction_id = ? AND user_id = ?', [
              row.id,
              userId,
            ]);
            const r = await tx.execute(
              'UPDATE transactions SET category_id = NULL WHERE id = ? AND user_id = ?',
              [row.id, userId]
            );
            updated += r.affectedRows;
          }
        }
      });
      res.json({ action, updated });
      return;
    }

    if (action === 'add_tag') {
      if (!tag) {
        res.status(400).json({ error: 'Tag text is required' });
        return;
      }
      let updated = 0;
      await db.withTransaction(async (tx) => {
        for (const row of ownedRows) {
          let tags: string[] = [];
          try {
            const p = row.tags_json ? JSON.parse(row.tags_json) : [];
            if (Array.isArray(p)) tags = p.filter((x): x is string => typeof x === 'string');
          } catch {
            tags = [];
          }
          if (!tags.some((t) => t.toLowerCase() === tag.toLowerCase())) {
            tags.push(tag);
          }
          const r = await tx.execute(
            'UPDATE transactions SET tags_json = ? WHERE id = ? AND user_id = ?',
            [JSON.stringify(tags), row.id, userId]
          );
          updated += r.affectedRows;
        }
      });
      res.json({ action, updated });
      return;
    }

    if (action === 'set_status') {
      if (!reconciliation_status) {
        res.status(400).json({ error: 'Reconciliation status is required' });
        return;
      }
      const ownedIds = ownedRows.map((r) => r.id);
      const ph = ownedIds.map(() => '?').join(', ');
      const resUpd = await db.execute(
        `UPDATE transactions SET reconciliation_status = ? WHERE user_id = ? AND id IN (${ph})`,
        [reconciliation_status, userId, ...ownedIds]
      );
      res.json({ action, updated: resUpd.affectedRows });
      return;
    }

    if (action === 'set_reimbursement') {
      if (!reimbursement_status) {
        res.status(400).json({ error: 'Reimbursement status is required' });
        return;
      }
      const ownedIds = ownedRows.map((r) => r.id);
      const ph = ownedIds.map(() => '?').join(', ');
      const resUpd = await db.execute(
        `UPDATE transactions SET reimbursement_status = ? WHERE user_id = ? AND id IN (${ph})`,
        [reimbursement_status, userId, ...ownedIds]
      );
      res.json({ action, updated: resUpd.affectedRows });
      return;
    }

    if (action === 'delete') {
      // Collect all transfer pairs + regular IDs to delete cleanly (and clean up receipt files)
      const groupIds = Array.from(
        new Set(ownedRows.map((r) => r.transfer_group_id).filter((g): g is string => Boolean(g)))
      );
      const allIdsToDelete = new Set(ownedRows.map((r) => r.id));
      if (groupIds.length > 0) {
        const gPh = groupIds.map(() => '?').join(', ');
        const peerRows = await db.query<{ id: string }>(
          `SELECT id FROM transactions WHERE user_id = ? AND transfer_group_id IN (${gPh})`,
          [userId, ...groupIds]
        );
        for (const p of peerRows) allIdsToDelete.add(p.id);
      }

      const finalIds = Array.from(allIdsToDelete);
      await deleteReceiptFilesForTransactions(db, userId, finalIds);

      const dPh = finalIds.map(() => '?').join(', ');
      const delRes = await db.execute(
        `DELETE FROM transactions WHERE user_id = ? AND id IN (${dPh})`,
        [userId, ...finalIds]
      );
      res.json({ action, deleted: delRes.affectedRows });
      return;
    }

    res.status(400).json({ error: 'Unsupported bulk action' });
  });

  // Reconciliation Mode: mark selected transactions reconciled against statement ending balance
  router.post('/reconcile', async (req, res) => {
    const userId = getAuthUserId(req);
    const parsed = reconcileFinishSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid reconciliation payload' });
      return;
    }

    const { account_id, statement_date, statement_balance_minor, transaction_ids } = parsed.data;
    const acc = await db.queryOne<{ id: string; initial_balance_minor: number }>(
      'SELECT id, initial_balance_minor FROM accounts WHERE id = ? AND user_id = ?',
      [account_id, userId]
    );
    if (!acc) {
      res.status(404).json({ error: 'Account not found' });
      return;
    }

    let reconciledCount = 0;
    await db.withTransaction(async (tx) => {
      if (transaction_ids.length > 0) {
        const ph = transaction_ids.map(() => '?').join(', ');
        const upd = await tx.execute(
          `UPDATE transactions
           SET reconciliation_status = 'reconciled'
           WHERE user_id = ? AND account_id = ? AND date <= ? AND id IN (${ph})`,
          [userId, account_id, statement_date, ...transaction_ids]
        );
        reconciledCount = upd.affectedRows;
      }
    });

    const balRow = await db.queryOne<{ delta: number }>(
      `SELECT COALESCE(SUM(
        CASE
          WHEN type = 'income' THEN amount_minor
          WHEN type = 'expense' AND is_refund = 0 THEN -amount_minor
          WHEN type = 'expense' AND is_refund = 1 THEN amount_minor
          WHEN type = 'transfer' AND transfer_direction = 'in' THEN amount_minor
          WHEN type = 'transfer' AND transfer_direction = 'out' THEN -amount_minor
          ELSE 0
        END
      ), 0) AS delta
      FROM transactions
      WHERE user_id = ? AND account_id = ? AND date <= ? AND reconciliation_status IN ('cleared', 'reconciled')`,
      [userId, account_id, statement_date]
    );

    const reconciledBalance = Number(acc.initial_balance_minor) + Number(balRow?.delta ?? 0);
    res.json({
      reconciled_count: reconciledCount,
      reconciled_balance_minor: reconciledBalance,
      statement_balance_minor,
      difference_minor: statement_balance_minor - reconciledBalance,
    });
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
    const tagsJson = JSON.stringify(data.tags ?? []);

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
            transfer_group_id, transfer_direction, is_refund, import_batch_id,
            reconciliation_status, tags_json, reimbursement_status, reimbursement_counterparty, reimbursable_minor, created_at
          ) VALUES (?, ?, ?, NULL, 'transfer', ?, ?, ?, ?, ?, 'out', 0, NULL, ?, ?, 'none', '', 0, ?)`,
          [
            outId,
            userId,
            sourceAcc.id,
            data.amount_minor,
            data.date,
            label,
            data.note,
            groupId,
            data.reconciliation_status,
            tagsJson,
            createdAt,
          ]
        );
        await tx.execute(
          `INSERT INTO transactions (
            id, user_id, account_id, category_id, type, amount_minor, date, merchant, note,
            transfer_group_id, transfer_direction, is_refund, import_batch_id,
            reconciliation_status, tags_json, reimbursement_status, reimbursement_counterparty, reimbursable_minor, created_at
          ) VALUES (?, ?, ?, NULL, 'transfer', ?, ?, ?, ?, ?, 'in', 0, NULL, ?, ?, 'none', '', 0, ?)`,
          [
            inId,
            userId,
            destAcc.id,
            data.amount_minor,
            data.date,
            label,
            data.note,
            groupId,
            data.reconciliation_status,
            tagsJson,
            createdAt,
          ]
        );
      });

      const [outTx, inTx] = await Promise.all([
        getTransactionById(db, userId, outId),
        getTransactionById(db, userId, inId),
      ]);
      res.status(201).json({ transaction: outTx, linked: inTx });
      return;
    }

    // Validate split categories if splits provided
    const splits = data.splits ?? [];
    if (splits.length > 0) {
      for (const s of splits) {
        if (s.category_id) {
          const sc = await db.queryOne<{ id: string; type: string }>(
            'SELECT id, type FROM categories WHERE id = ? AND user_id = ?',
            [s.category_id, userId]
          );
          if (!sc) {
            res.status(404).json({ error: 'Split references a category that does not exist' });
            return;
          }
          if (sc.type !== data.type) {
            res.status(400).json({ error: 'Split category type does not match transaction type' });
            return;
          }
        }
      }
    }

    let categoryId: string | null = splits.length > 0 ? null : data.category_id ?? null;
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
    }

    const id = crypto.randomUUID();
    const reimbStatus = data.type === 'expense' ? data.reimbursement_status : 'none';
    const reimbMinor = reimbStatus !== 'none' ? data.reimbursable_minor : 0;
    const reimbParty = reimbStatus !== 'none' ? data.reimbursement_counterparty : '';

    await db.withTransaction(async (tx) => {
      await tx.execute(
        `INSERT INTO transactions (
          id, user_id, account_id, category_id, type, amount_minor, date, merchant, note,
          transfer_group_id, transfer_direction, is_refund, import_batch_id,
          reconciliation_status, tags_json, reimbursement_status, reimbursement_counterparty, reimbursable_minor, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, NULL, ?, ?, ?, ?, ?, ?)`,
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
          data.reconciliation_status,
          tagsJson,
          reimbStatus,
          reimbParty,
          reimbMinor,
          createdAt,
        ]
      );

      for (const s of splits) {
        await tx.execute(
          `INSERT INTO transaction_splits (id, user_id, transaction_id, category_id, amount_minor, note)
           VALUES (?, ?, ?, ?, ?, ?)`,
          [crypto.randomUUID(), userId, id, s.category_id ?? null, s.amount_minor, s.note ?? '']
        );
      }
    });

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
      reconciliation_status: string;
      tags_json: string | null;
      reimbursement_status: string;
      reimbursement_counterparty: string;
      reimbursable_minor: number;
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
    const nextRecon = data.reconciliation_status ?? existing.reconciliation_status;
    const nextTagsJson =
      data.tags !== undefined ? JSON.stringify(data.tags) : existing.tags_json ?? '[]';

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
           SET account_id = ?, amount_minor = ?, date = ?, merchant = ?, note = ?, reconciliation_status = ?, tags_json = ?
           WHERE id = ? AND user_id = ?`,
          [nextFromId, nextAmount, nextDate, nextMerchant, nextNote, nextRecon, nextTagsJson, outLeg.id, userId]
        );
        await tx.execute(
          `UPDATE transactions
           SET account_id = ?, amount_minor = ?, date = ?, merchant = ?, note = ?, reconciliation_status = ?, tags_json = ?
           WHERE id = ? AND user_id = ?`,
          [nextToId, nextAmount, nextDate, nextMerchant, nextNote, nextRecon, nextTagsJson, inLeg.id, userId]
        );
      });

      const updated = await getTransactionById(db, userId, id);
      res.json({ transaction: updated });
      return;
    }

    const nextType = data.type && data.type !== 'transfer' ? data.type : existing.type;
    const nextAccountId = data.account_id ?? existing.account_id;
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

    const nextReimbStatus =
      nextType === 'expense'
        ? data.reimbursement_status ?? existing.reimbursement_status
        : 'none';
    const nextReimbMinor =
      nextReimbStatus !== 'none'
        ? data.reimbursable_minor !== undefined
          ? data.reimbursable_minor
          : Number(existing.reimbursable_minor)
        : 0;
    const nextReimbParty =
      nextReimbStatus !== 'none'
        ? data.reimbursement_counterparty ?? existing.reimbursement_counterparty
        : '';

    if (nextReimbMinor > nextAmount) {
      res.status(400).json({ error: 'Reimbursable amount cannot exceed total transaction amount' });
      return;
    }

    const ownedAcc = await db.queryOne<{ id: string }>(
      'SELECT id FROM accounts WHERE id = ? AND user_id = ?',
      [nextAccountId, userId]
    );
    if (!ownedAcc) {
      res.status(404).json({ error: 'Selected account does not exist' });
      return;
    }

    // Validate splits if supplied
    if (data.splits !== undefined) {
      if (data.splits.length > 0) {
        const splitSum = data.splits.reduce((acc, s) => acc + s.amount_minor, 0);
        if (splitSum !== nextAmount) {
          res.status(400).json({ error: 'Split amounts must sum exactly to the transaction total' });
          return;
        }
        for (const s of data.splits) {
          if (s.category_id) {
            const sc = await db.queryOne<{ id: string; type: string }>(
              'SELECT id, type FROM categories WHERE id = ? AND user_id = ?',
              [s.category_id, userId]
            );
            if (!sc) {
              res.status(404).json({ error: 'Split references a category that does not exist' });
              return;
            }
            if (sc.type !== nextType) {
              res.status(400).json({ error: 'Split category type does not match transaction type' });
              return;
            }
          }
        }
      }
    }

    const hasSplitsNow = data.splits !== undefined && data.splits.length > 0;
    const nextCategoryId = hasSplitsNow
      ? null
      : data.category_id !== undefined
        ? data.category_id
        : existing.category_id;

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

    await db.withTransaction(async (tx) => {
      await tx.execute(
        `UPDATE transactions
         SET account_id = ?, category_id = ?, type = ?, amount_minor = ?, date = ?, merchant = ?, note = ?, is_refund = ?,
             reconciliation_status = ?, tags_json = ?, reimbursement_status = ?, reimbursement_counterparty = ?, reimbursable_minor = ?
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
          nextRecon,
          nextTagsJson,
          nextReimbStatus,
          nextReimbParty,
          nextReimbMinor,
          id,
          userId,
        ]
      );

      if (data.splits !== undefined) {
        await tx.execute('DELETE FROM transaction_splits WHERE transaction_id = ? AND user_id = ?', [
          id,
          userId,
        ]);
        for (const s of data.splits) {
          await tx.execute(
            `INSERT INTO transaction_splits (id, user_id, transaction_id, category_id, amount_minor, note)
             VALUES (?, ?, ?, ?, ?, ?)`,
            [crypto.randomUUID(), userId, id, s.category_id ?? null, s.amount_minor, s.note ?? '']
          );
        }
      }
    });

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

    const idsForCleanup: string[] = [id];
    if (existing.transfer_group_id) {
      const peers = await db.query<{ id: string }>(
        'SELECT id FROM transactions WHERE transfer_group_id = ? AND user_id = ?',
        [existing.transfer_group_id, userId]
      );
      for (const p of peers) idsForCleanup.push(p.id);
    }
    await deleteReceiptFilesForTransactions(db, userId, idsForCleanup);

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
