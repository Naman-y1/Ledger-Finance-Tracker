import { Router } from 'express';
import type { DB } from '../db/database.js';
import type { CalendarSystem } from '../../shared/types.js';
import { getCurrentMonth, isValidMonthString } from '../../shared/dates.js';
import { getCurrentBsMonth, isValidBsMonthString } from '../../shared/bsCalendar.js';
import { getReportsData } from '../services/ledger.js';
import { getAuthUserId } from '../middleware/auth.js';

export function createReportsRouter(db: DB): Router {
  const router = Router();

  router.get('/', async (req, res) => {
    const userId = getAuthUserId(req);
    const calendar: CalendarSystem = req.query.calendar === 'bs' ? 'bs' : 'ad';
    const netWorthMonths = req.query.netWorthMonths ? Number(req.query.netWorthMonths) : 12;
    const monthParam = req.query.month
      ? String(req.query.month)
      : calendar === 'bs'
        ? getCurrentBsMonth()
        : getCurrentMonth();

    const valid =
      calendar === 'bs' ? isValidBsMonthString(monthParam) : isValidMonthString(monthParam);
    if (!valid) {
      res.status(400).json({ error: 'Invalid month parameter. Expected YYYY-MM.' });
      return;
    }
    res.json(await getReportsData(db, userId, monthParam, calendar, netWorthMonths));
  });

  return router;
}
