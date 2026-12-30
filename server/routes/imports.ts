import { Router } from 'express';
import type { DB } from '../db/database.js';
import { csvCommitRequestSchema, csvPreviewRequestSchema } from '../../shared/schemas.js';
import {
  commitCsvImport,
  listImportBatches,
  previewCsvImport,
  undoImportBatch,
} from '../services/csvImport.js';
import { getAuthUserId } from '../middleware/auth.js';

export function createImportsRouter(db: DB): Router {
  const router = Router();

  router.get('/batches', async (req, res) => {
    const userId = getAuthUserId(req);
    res.json({ items: await listImportBatches(db, userId) });
  });

  router.post('/preview', async (req, res) => {
    const userId = getAuthUserId(req);
    const parsed = csvPreviewRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message ?? 'Invalid CSV preview request',
        fieldErrors: parsed.error.flatten().fieldErrors,
      });
      return;
    }

    const { account_id, headers, rows, mapping } = parsed.data;
    const acc = await db.queryOne<{ id: string }>(
      'SELECT id FROM accounts WHERE id = ? AND user_id = ?',
      [account_id, userId]
    );
    if (!acc) {
      res.status(404).json({ error: 'Selected target account does not exist' });
      return;
    }

    if (mapping.amountMode === 'single' && !mapping.amountColumn) {
      res.status(400).json({ error: 'Select an Amount column' });
      return;
    }
    if (mapping.amountMode === 'split' && !mapping.debitColumn && !mapping.creditColumn) {
      res.status(400).json({ error: 'Select at least a Debit or Credit column' });
      return;
    }

    try {
      const preview = await previewCsvImport(db, userId, account_id, headers, rows, mapping);
      res.json(preview);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Preview failed' });
    }
  });

  router.post('/commit', async (req, res) => {
    const userId = getAuthUserId(req);
    const parsed = csvCommitRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message ?? 'Invalid import payload',
        fieldErrors: parsed.error.flatten().fieldErrors,
      });
      return;
    }

    try {
      const result = await commitCsvImport(db, userId, parsed.data);
      res.status(201).json(result);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Import failed';
      res.status(msg.includes('not found') ? 404 : 400).json({ error: msg });
    }
  });

  router.delete('/batches/:id', async (req, res) => {
    const userId = getAuthUserId(req);
    const batchId = String(req.params.id);
    try {
      const result = await undoImportBatch(db, userId, batchId);
      res.json({ undone: true, deleted_transactions: result.deletedTransactions });
    } catch (err) {
      res.status(404).json({ error: err instanceof Error ? err.message : 'Batch not found' });
    }
  });

  return router;
}
