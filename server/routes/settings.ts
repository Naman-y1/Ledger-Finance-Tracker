import { Router, type RequestHandler } from 'express';
import type { DB } from '../db/database.js';
import { seedSampleDataForUser } from '../db/seed.js';
import { updateSettingsSchema } from '../../shared/schemas.js';
import { exportUserData, getUserSettings } from '../services/ledger.js';
import { extractRequestMeta, recordAuditLog } from '../services/audit.js';
import { getAuthUserId } from '../middleware/auth.js';

const noopMiddleware: RequestHandler = (_req, _res, next) => next();

export function createSettingsRouter(db: DB, heavyLimit: RequestHandler = noopMiddleware): Router {
  const router = Router();

  router.get('/', async (req, res) => {
    const userId = getAuthUserId(req);
    res.json(await getUserSettings(db, userId));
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

    const current = await getUserSettings(db, userId);
    const nextCurrency = parsed.data.currency ?? current.currency;
    const nextCalendar = parsed.data.calendar_system ?? current.calendar_system;
    const nextFormat = parsed.data.number_format ?? current.number_format;
    const nowIso = new Date().toISOString();

    await db.withTransaction(async (tx) => {
      await tx.execute(
        `INSERT INTO user_settings (user_id, currency, calendar_system, number_format, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE
           currency = VALUES(currency),
           calendar_system = VALUES(calendar_system),
           number_format = VALUES(number_format),
           updated_at = VALUES(updated_at)`,
        [userId, nextCurrency, nextCalendar, nextFormat, nowIso]
      );

      if (parsed.data.currency && parsed.data.applyToAccounts) {
        await tx.execute('UPDATE accounts SET currency = ? WHERE user_id = ?', [
          nextCurrency,
          userId,
        ]);
      }
    });

    res.json({
      currency: nextCurrency,
      calendar_system: nextCalendar,
      number_format: nextFormat,
    });
  });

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

  router.get('/export', heavyLimit, async (req, res) => {
    const userId = getAuthUserId(req);
    const exported = await exportUserData(db, userId);
    await recordAuditLog(db, {
      userId,
      eventType: 'data_exported',
      meta: extractRequestMeta(req),
      detail: `Exported ${exported.transactions.length} transactions`,
    });
    res.json(exported);
  });

  return router;
}
