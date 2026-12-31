import { Router } from 'express';
import type { DB } from '../db/database.js';
import { upsertFxRateSchema } from '../../shared/schemas.js';
import { deleteFxRate, listFxRates, upsertFxRate } from '../services/fx.js';
import { sendRouteError } from '../services/errors.js';
import { getAuthUserId } from '../middleware/auth.js';

export function createFxRouter(db: DB): Router {
  const router = Router();

  router.get('/', async (req, res) => {
    const userId = getAuthUserId(req);
    res.json({ items: await listFxRates(db, userId) });
  });

  router.put('/', async (req, res) => {
    const userId = getAuthUserId(req);
    const parsed = upsertFxRateSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message ?? 'Invalid exchange rate',
        fieldErrors: parsed.error.flatten().fieldErrors,
      });
      return;
    }

    try {
      const saved = await upsertFxRate(db, userId, parsed.data);
      res.json(saved);
    } catch (err) {
      sendRouteError(res, err, 'Failed to save FX rate');
    }
  });

  router.delete('/:id', async (req, res) => {
    const userId = getAuthUserId(req);
    const ok = await deleteFxRate(db, userId, String(req.params.id));
    if (!ok) {
      res.status(404).json({ error: 'Exchange rate snapshot not found' });
      return;
    }
    res.json({ deleted: true });
  });

  return router;
}
