import { Router } from 'express';
import type { DB } from '../db/database.js';
import {
  createCategorizationRuleSchema,
  evaluateRuleSchema,
  updateCategorizationRuleSchema,
} from '../../shared/schemas.js';
import { getAuthUserId } from '../middleware/auth.js';
import { sendRouteError } from '../services/errors.js';
import {
  createCategorizationRule,
  evaluateRulesAgainstEntry,
  listCategorizationRules,
} from '../services/rules.js';

export function createRulesRouter(db: DB): Router {
  const router = Router();

  router.get('/', async (req, res) => {
    const userId = getAuthUserId(req);
    res.json({ items: await listCategorizationRules(db, userId) });
  });

  router.post('/evaluate', async (req, res) => {
    const userId = getAuthUserId(req);
    const parsed = evaluateRuleSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid evaluation payload' });
      return;
    }
    const rules = await listCategorizationRules(db, userId);
    const match = evaluateRulesAgainstEntry(rules, parsed.data);
    res.json({ match });
  });

  router.post('/', async (req, res) => {
    const userId = getAuthUserId(req);
    const parsed = createCategorizationRuleSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid rule' });
      return;
    }

    try {
      const created = await createCategorizationRule(db, userId, parsed.data);
      res.status(201).json(created);
    } catch (err) {
      sendRouteError(res, err, 'Failed to create rule');
    }
  });

  router.patch('/:id', async (req, res) => {
    const userId = getAuthUserId(req);
    const id = String(req.params.id);
    const existing = await db.queryOne<{ id: string }>(
      'SELECT id FROM categorization_rules WHERE id = ? AND user_id = ?',
      [id, userId]
    );
    if (!existing) {
      res.status(404).json({ error: 'Rule not found' });
      return;
    }

    const parsed = updateCategorizationRuleSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid rule update' });
      return;
    }

    const d = parsed.data;
    if (d.category_id) {
      const cat = await db.queryOne<{ id: string }>(
        'SELECT id FROM categories WHERE id = ? AND user_id = ?',
        [d.category_id, userId]
      );
      if (!cat) {
        res.status(404).json({ error: 'Selected category not found' });
        return;
      }
    }

    const updates: string[] = [];
    const values: (string | number | null)[] = [];
    if (d.name !== undefined) {
      updates.push('name = ?');
      values.push(d.name);
    }
    if (d.match_field !== undefined) {
      updates.push('match_field = ?');
      values.push(d.match_field);
    }
    if (d.match_type !== undefined) {
      updates.push('match_type = ?');
      values.push(d.match_type);
    }
    if (d.pattern !== undefined) {
      updates.push('pattern = ?');
      values.push(d.pattern);
    }
    if (d.tx_type !== undefined) {
      updates.push('tx_type = ?');
      values.push(d.tx_type);
    }
    if (d.category_id !== undefined) {
      updates.push('category_id = ?');
      values.push(d.category_id);
    }
    if (d.tag !== undefined) {
      updates.push('tag = ?');
      values.push(d.tag);
    }
    if (d.priority !== undefined) {
      updates.push('priority = ?');
      values.push(d.priority);
    }
    if (d.is_active !== undefined) {
      updates.push('is_active = ?');
      values.push(d.is_active ? 1 : 0);
    }

    if (updates.length > 0) {
      values.push(id, userId);
      await db.execute(
        `UPDATE categorization_rules SET ${updates.join(', ')} WHERE id = ? AND user_id = ?`,
        values
      );
    }

    const updated = (await listCategorizationRules(db, userId)).find((r) => r.id === id);
    res.json(updated);
  });

  router.delete('/:id', async (req, res) => {
    const userId = getAuthUserId(req);
    const resDel = await db.execute(
      'DELETE FROM categorization_rules WHERE id = ? AND user_id = ?',
      [String(req.params.id), userId]
    );
    if (resDel.affectedRows === 0) {
      res.status(404).json({ error: 'Rule not found' });
      return;
    }
    res.json({ deleted: true });
  });

  return router;
}
