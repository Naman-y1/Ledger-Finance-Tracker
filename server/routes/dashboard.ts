import { Router } from 'express';
import type { DB } from '../db/database.js';
import { getCurrentMonth, isValidMonthString } from '../../shared/dates.js';
import { getDashboardData } from '../services/ledger.js';
import { getAuthUserId } from '../middleware/auth.js';

export function createDashboardRouter(db: DB): Router {
  const router = Router();

  router.get('/', async (req, res) => {
    const userId = getAuthUserId(req);
    const monthParam = req.query.month ? String(req.query.month) : getCurrentMonth();
    if (!isValidMonthString(monthParam)) {
      res.status(400).json({ error: 'Invalid month parameter. Expected YYYY-MM.' });
      return;
    }
    res.json(await getDashboardData(db, userId, monthParam));
  });

  return router;
}
