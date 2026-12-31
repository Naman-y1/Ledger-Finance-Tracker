import crypto from 'node:crypto';
import type { DB } from '../db/database.js';
import type { CategorizationRule } from '../../shared/types.js';

export async function listCategorizationRules(
  db: DB,
  userId: string
): Promise<CategorizationRule[]> {
  const rows = await db.query<{
    id: string;
    name: string;
    match_field: 'merchant' | 'note' | 'any';
    match_type: 'contains' | 'starts_with' | 'exact';
    pattern: string;
    tx_type: 'income' | 'expense' | 'any';
    category_id: string | null;
    category_name: string | null;
    tag: string;
    priority: number;
    is_active: number;
    created_at: string;
  }>(
    `SELECT r.*, c.name AS category_name
     FROM categorization_rules r
     LEFT JOIN categories c ON c.id = r.category_id AND c.user_id = r.user_id
     WHERE r.user_id = ?
     ORDER BY r.priority ASC, r.created_at ASC`,
    [userId]
  );

  return rows.map((r) => ({
    ...r,
    priority: Number(r.priority),
    is_active: Number(r.is_active) === 1,
  }));
}

export interface RuleMatchResult {
  rule_id: string;
  rule_name: string;
  category_id: string | null;
  tag: string;
}

function matchesPattern(
  haystack: string,
  pattern: string,
  matchType: 'contains' | 'starts_with' | 'exact'
): boolean {
  const h = haystack.trim().toLowerCase();
  const p = pattern.trim().toLowerCase();
  if (!h || !p) return false;
  if (matchType === 'exact') return h === p;
  if (matchType === 'starts_with') return h.startsWith(p);
  return h.includes(p);
}

/**
 * Evaluates explicit user-defined auto-categorization rules in priority order.
 * Shared across both manual transaction entry and Step 3 of the CSV Import Wizard.
 */
export function evaluateRulesAgainstEntry(
  rules: readonly CategorizationRule[],
  entry: { merchant: string; note?: string; type: 'income' | 'expense' }
): RuleMatchResult | null {
  for (const rule of rules) {
    if (!rule.is_active) continue;
    if (rule.tx_type !== 'any' && rule.tx_type !== entry.type) continue;

    let hit = false;
    if (rule.match_field === 'merchant') {
      hit = matchesPattern(entry.merchant, rule.pattern, rule.match_type);
    } else if (rule.match_field === 'note') {
      hit = matchesPattern(entry.note ?? '', rule.pattern, rule.match_type);
    } else {
      hit =
        matchesPattern(entry.merchant, rule.pattern, rule.match_type) ||
        matchesPattern(entry.note ?? '', rule.pattern, rule.match_type);
    }

    if (hit) {
      return {
        rule_id: rule.id,
        rule_name: rule.name,
        category_id: rule.category_id,
        tag: rule.tag,
      };
    }
  }
  return null;
}

export async function createCategorizationRule(
  db: DB,
  userId: string,
  data: {
    name: string;
    match_field: 'merchant' | 'note' | 'any';
    match_type: 'contains' | 'starts_with' | 'exact';
    pattern: string;
    tx_type: 'income' | 'expense' | 'any';
    category_id?: string | null;
    tag: string;
    priority: number;
    is_active: boolean;
  }
): Promise<CategorizationRule> {
  if (data.category_id) {
    const cat = await db.queryOne<{ id: string; type: string }>(
      'SELECT id, type FROM categories WHERE id = ? AND user_id = ?',
      [data.category_id, userId]
    );
    if (!cat) throw new Error('Selected category not found');
    if (data.tx_type !== 'any' && cat.type !== data.tx_type) {
      throw new Error('Category type does not match rule transaction type');
    }
  }

  const id = crypto.randomUUID();
  const createdAt = new Date().toISOString();
  await db.execute(
    `INSERT INTO categorization_rules (
      id, user_id, name, match_field, match_type, pattern, tx_type, category_id, tag, priority, is_active, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      id,
      userId,
      data.name,
      data.match_field,
      data.match_type,
      data.pattern,
      data.tx_type,
      data.category_id ?? null,
      data.tag,
      data.priority,
      data.is_active ? 1 : 0,
      createdAt,
    ]
  );

  return (await listCategorizationRules(db, userId)).find((r) => r.id === id)!;
}
