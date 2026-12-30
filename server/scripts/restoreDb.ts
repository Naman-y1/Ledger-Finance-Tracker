import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDatabase, type DB } from '../db/database.js';
import {
  BACKUP_TABLES,
  writeBackupFile,
  type BackupTableName,
  type FullDatabaseSnapshot,
} from './backupDb.js';

const DELETE_ORDER: readonly BackupTableName[] = [
  'transactions',
  'budgets',
  'import_batches',
  'accounts',
  'categories',
  'user_settings',
  'recovery_codes',
  'sessions',
  'users',
  'app_meta',
];

const TABLE_COLUMNS: Record<BackupTableName, readonly string[]> = {
  app_meta: ['key', 'value'],
  users: ['id', 'username', 'username_lower', 'password_hash', 'created_at'],
  sessions: ['token_hash', 'user_id', 'created_at', 'expires_at', 'last_seen_at'],
  recovery_codes: ['id', 'user_id', 'code_hash', 'used_at', 'created_at'],
  user_settings: ['user_id', 'currency', 'updated_at'],
  accounts: [
    'id',
    'user_id',
    'name',
    'type',
    'currency',
    'initial_balance_minor',
    'is_archived',
    'created_at',
  ],
  categories: ['id', 'user_id', 'name', 'type', 'color', 'icon'],
  import_batches: [
    'id',
    'user_id',
    'account_id',
    'filename',
    'imported_count',
    'skipped_count',
    'error_count',
    'created_at',
  ],
  transactions: [
    'id',
    'user_id',
    'account_id',
    'category_id',
    'type',
    'amount_minor',
    'date',
    'merchant',
    'note',
    'transfer_group_id',
    'transfer_direction',
    'is_refund',
    'import_batch_id',
    'created_at',
  ],
  budgets: ['id', 'user_id', 'category_id', 'month', 'limit_minor', 'rollover_enabled'],
};

export function validateSnapshot(data: unknown): FullDatabaseSnapshot {
  if (!data || typeof data !== 'object') {
    throw new Error('Invalid backup file: expected JSON object');
  }
  const obj = data as Partial<FullDatabaseSnapshot>;
  if (obj.format !== 'ledger-mysql-backup-v1' || !obj.tables || typeof obj.tables !== 'object') {
    throw new Error('Unsupported backup format');
  }
  for (const table of BACKUP_TABLES) {
    if (!Array.isArray(obj.tables[table])) {
      throw new Error(`Backup file is missing table array "${table}"`);
    }
  }
  return obj as FullDatabaseSnapshot;
}

/**
 * Atomically restores a validated full MySQL backup snapshot.
 * Server-side CLI utility only — never exposed via HTTP routes.
 */
export async function restoreFullDatabaseSnapshot(
  db: DB,
  snapshot: FullDatabaseSnapshot
): Promise<Record<BackupTableName, number>> {
  const validated = validateSnapshot(snapshot);
  const restoredCounts = {} as Record<BackupTableName, number>;

  await db.withTransaction(async (tx) => {
    for (const table of DELETE_ORDER) {
      await tx.execute(`DELETE FROM \`${table}\``);
    }

    for (const table of BACKUP_TABLES) {
      const cols = TABLE_COLUMNS[table];
      const rows = validated.tables[table];
      const colSql = cols.map((c) => `\`${c}\``).join(', ');
      const placeholders = cols.map(() => '?').join(', ');

      for (const row of rows) {
        const values = cols.map((c) => (row[c] === undefined ? null : row[c]));
        await tx.execute(
          `INSERT INTO \`${table}\` (${colSql}) VALUES (${placeholders})`,
          values
        );
      }
      restoredCounts[table] = rows.length;
    }
  });

  return restoredCounts;
}

function parseArg(flag: string): string | undefined {
  const idx = process.argv.indexOf(flag);
  if (idx >= 0 && idx + 1 < process.argv.length) {
    return process.argv[idx + 1];
  }
  return undefined;
}

async function runCli() {
  const fileArg = parseArg('--file');
  const confirmed = process.argv.includes('--yes');

  if (!fileArg || !confirmed) {
    console.error(
      'Usage: npm run db:restore -- --file backups/<backup-file>.json --yes'
    );
    console.error('WARNING: Restoring replaces all data in the target MySQL database.');
    process.exit(1);
  }

  const resolved = path.resolve(fileArg);
  if (!fs.existsSync(resolved)) {
    throw new Error(`Backup file not found: ${resolved}`);
  }

  const raw = JSON.parse(fs.readFileSync(resolved, 'utf8'));
  const snapshot = validateSnapshot(raw);

  const db = await createDatabase();
  try {
    const preBackup = await writeBackupFile(db);
    console.log(`[db:restore] Saved safety pre-restore backup to ${preBackup}`);

    const counts = await restoreFullDatabaseSnapshot(db, snapshot);
    console.log('[db:restore] Restore completed successfully:');
    for (const table of BACKUP_TABLES) {
      console.log(`  - ${table}: ${counts[table]} rows`);
    }
  } finally {
    await db.close();
  }
}

const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectRun) {
  runCli().catch((err) => {
    console.error('[db:restore] Error:', err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
