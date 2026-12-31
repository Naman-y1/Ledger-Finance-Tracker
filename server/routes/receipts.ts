import { Router } from 'express';
import type { DB } from '../db/database.js';
import { uploadReceiptSchema } from '../../shared/schemas.js';
import { getAuthUserId } from '../middleware/auth.js';
import {
  deleteReceiptById,
  getReceiptForDownload,
  listTransactionReceipts,
  saveTransactionReceipt,
} from '../services/receipts.js';

export function createReceiptsRouter(db: DB): Router {
  const router = Router();

  router.get('/transaction/:transactionId', async (req, res) => {
    const userId = getAuthUserId(req);
    const txId = String(req.params.transactionId);
    const tx = await db.queryOne<{ id: string }>(
      'SELECT id FROM transactions WHERE id = ? AND user_id = ?',
      [txId, userId]
    );
    if (!tx) {
      res.status(404).json({ error: 'Transaction not found' });
      return;
    }
    res.json({ items: await listTransactionReceipts(db, userId, txId) });
  });

  router.post('/transaction/:transactionId', async (req, res) => {
    const userId = getAuthUserId(req);
    const txId = String(req.params.transactionId);
    const parsed = uploadReceiptSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid receipt upload' });
      return;
    }

    try {
      const saved = await saveTransactionReceipt(db, userId, txId, parsed.data);
      res.status(201).json(saved);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Receipt upload failed';
      res.status(msg.includes('not found') ? 404 : 400).json({ error: msg });
    }
  });

  router.get('/:id/file', async (req, res) => {
    const userId = getAuthUserId(req);
    const file = await getReceiptForDownload(db, userId, String(req.params.id));
    if (!file) {
      res.status(404).json({ error: 'Receipt not found' });
      return;
    }
    res.setHeader('Content-Type', file.mimeType);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader(
      'Content-Disposition',
      `inline; filename="${file.originalFilename.replace(/"/g, '')}"`
    );
    res.send(file.buffer);
  });

  router.delete('/:id', async (req, res) => {
    const userId = getAuthUserId(req);
    const ok = await deleteReceiptById(db, userId, String(req.params.id));
    if (!ok) {
      res.status(404).json({ error: 'Receipt not found' });
      return;
    }
    res.json({ deleted: true });
  });

  return router;
}
