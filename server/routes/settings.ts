import { Router } from 'express';
import type { DB } from '../db/database.js';
import { seedSampleDataForUser } from '../db/seed.js';
import { updateSettingsSchema } from '../../shared/schemas.js';
import { exportUserData, getPrimaryCurrency } from '../services/ledger.js';
import { getAuthUserId } from '../middleware/auth.js';

export function createSettingsRouter(db: DB): Router {
  const router = Router();

  router.get('/', async (req, res) => {
    const userId = getAuthUserId(req);
    res.json({ currency: await getPrimaryCurrency(db, userId) });
  });

  router.patch('/', async (req, res) => {
    const userId = getAuthUserId(req);
    const parsed = updateSettingsSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message ?? 'Invalid settings update',
        fieldErrors: parsed.error.flatten().fieldErrors,
      });
      return;
    }

    const { currency, applyToAccounts } = parsed.data;
    const nowIso = new Date().toISOString();

    await db.withTransaction(async (tx) => {
      await tx.execute(
        `INSERT INTO user_settings (user_id, currency, updated_at)
         VALUES (?, ?, ?)
         ON DUPLICATE KEY UPDATE
           currency = VALUES(currency),
           updated_at = VALUES(updated_at)`,
        [userId, currency, nowIso]
      );

      if (applyToAccounts) {
        await tx.execute('UPDATE accounts SET currency = ? WHERE user_id = ?', [currency, userId]);
      }
    });

    res.json({ currency });
  });

  /**
   * Opt-in sample data loader strictly for the authenticated user.
   */
  router.post('/sample-data', async (req, res) => {
    const userId = getAuthUserId(req);
    const existing = await db.queryOne<{ count: number }>(
      'SELECT COUNT(*) AS count FROM accounts WHERE user_id = ?',
      [userId]
    );

    if (Number(existing?.count ?? 0) > 0) {
      res.status(409).json({
        error: 'Sample data can only be loaded when you have no accounts yet.',
      });
      return;
    }

    const result = await seedSampleDataForUser(db, userId);
    res.status(201).json(result);
  });

  /**
   * Personal data export strictly scoped to the authenticated session user.
   * Full database backup and restore remain server-side CLI scripts only.
   */
  router.get('/export', async (req, res) => {
    const userId = getAuthUserId(req);
    res.json(await exportUserData(db, userId));
  });

  return router;
}
