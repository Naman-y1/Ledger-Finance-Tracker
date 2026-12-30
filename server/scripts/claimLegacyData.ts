import 'dotenv/config';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDatabase, type DB } from '../db/database.js';

export interface ClaimSummary {
  username: string;
  userId: string;
  accounts: number;
  categories: number;
  transactions: number;
  budgets: number;
  importBatches: number;
  removedUnusedDefaultCategories: number;
}

/**
 * One-time local CLI helper that assigns all legacy unclaimed rows (`user_id IS NULL`)
 * in MySQL to a specifically named user account.
 * Never assigns legacy data automatically to whoever signs up first.
 */
export async function claimLegacyDataForUsername(
  db: DB,
  username: string
): Promise<ClaimSummary> {
  const user = await db.queryOne<{ id: string; username: string }>(
    'SELECT id, username FROM users WHERE username_lower = ?',
    [username.trim().toLowerCase()]
  );

  if (!user) {
    throw new Error(
      `User "${username}" not found. Sign up in the app first, then run this script with your username.`
    );
  }

  let accounts = 0;
  let categories = 0;
  let transactions = 0;
  let budgets = 0;
  let importBatches = 0;
  let removedUnusedDefaultCategories = 0;

  await db.withTransaction(async (tx) => {
    const legacyCats = await tx.query<{ id: string; name: string; type: string }>(
      'SELECT id, name, type FROM categories WHERE user_id IS NULL'
    );

    if (legacyCats.length > 0) {
      const legacyKeySet = new Set(
        legacyCats.map((c) => `${c.type}|${c.name.toLowerCase()}`)
      );

      const userCats = await tx.query<{
        id: string;
        name: string;
        type: string;
        tx_cnt: number;
        b_cnt: number;
      }>(
        `SELECT
          c.id,
          c.name,
          c.type,
          (SELECT COUNT(*) FROM transactions t WHERE t.category_id = c.id) AS tx_cnt,
          (SELECT COUNT(*) FROM budgets b WHERE b.category_id = c.id) AS b_cnt
        FROM categories c
        WHERE c.user_id = ?`,
        [user.id]
      );

      for (const uc of userCats) {
        const key = `${uc.type}|${uc.name.toLowerCase()}`;
        if (legacyKeySet.has(key) && Number(uc.tx_cnt) === 0 && Number(uc.b_cnt) === 0) {
          const delRes = await tx.execute(
            'DELETE FROM categories WHERE id = ? AND user_id = ?',
            [uc.id, user.id]
          );
          removedUnusedDefaultCategories += delRes.affectedRows;
        }
      }
    }

    accounts = (
      await tx.execute('UPDATE accounts SET user_id = ? WHERE user_id IS NULL', [user.id])
    ).affectedRows;
    categories = (
      await tx.execute('UPDATE categories SET user_id = ? WHERE user_id IS NULL', [user.id])
    ).affectedRows;
    importBatches = (
      await tx.execute('UPDATE import_batches SET user_id = ? WHERE user_id IS NULL', [user.id])
    ).affectedRows;
    transactions = (
      await tx.execute('UPDATE transactions SET user_id = ? WHERE user_id IS NULL', [user.id])
    ).affectedRows;
    budgets = (
      await tx.execute('UPDATE budgets SET user_id = ? WHERE user_id IS NULL', [user.id])
    ).affectedRows;

    const legacyCurrency = await tx.queryOne<{ value: string }>(
      "SELECT value FROM app_meta WHERE `key` = 'currency'"
    );
    if (legacyCurrency?.value && accounts > 0) {
      await tx.execute(
        `INSERT INTO user_settings (user_id, currency, updated_at)
         VALUES (?, ?, ?)
         ON DUPLICATE KEY UPDATE currency = VALUES(currency), updated_at = VALUES(updated_at)`,
        [user.id, legacyCurrency.value, new Date().toISOString()]
      );
    }
  });

  return {
    username: user.username,
    userId: user.id,
    accounts,
    categories,
    transactions,
    budgets,
    importBatches,
    removedUnusedDefaultCategories,
  };
}

function parseArg(flag: string): string | undefined {
  const idx = process.argv.indexOf(flag);
  if (idx >= 0 && idx + 1 < process.argv.length) {
    return process.argv[idx + 1];
  }
  return undefined;
}

async function runCli() {
  const username = parseArg('--username');

  if (!username) {
    console.error('Usage: npm run claim-data -- --username <your-username>');
    process.exit(1);
  }

  const db = await createDatabase();
  try {
    const summary = await claimLegacyDataForUsername(db, username);
    console.log(`[claim-data] Assigned legacy data to "${summary.username}" (${summary.userId}):`);
    console.log(`  - Accounts:       ${summary.accounts}`);
    console.log(`  - Categories:     ${summary.categories} (replaced ${summary.removedUnusedDefaultCategories} empty defaults)`);
    console.log(`  - Transactions:   ${summary.transactions}`);
    console.log(`  - Budgets:        ${summary.budgets}`);
    console.log(`  - Import batches: ${summary.importBatches}`);
  } finally {
    await db.close();
  }
}

const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectRun) {
  runCli().catch((err) => {
    console.error('[claim-data] Error:', err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
