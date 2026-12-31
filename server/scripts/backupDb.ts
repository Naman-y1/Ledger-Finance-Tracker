import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDatabase, type DB } from '../db/database.js';

export const BACKUP_TABLES = [
  'app_meta',
  'users',
  'sessions',
  'twofa_challenges',
  'audit_logs',
  'recovery_codes',
  'user_settings',
  'accounts',
  'categories',
  'import_batches',
  'transactions',
  'budgets',
  'transaction_splits',
  'receipts',
  'recurring_rules',
  'recurring_occurrences',
  'savings_goals',
  'fx_rates',
  'categorization_rules',
] as const;

export type BackupTableName = (typeof BACKUP_TABLES)[number];

export interface FullDatabaseSnapshot {
  format: 'ledger-mysql-backup-v1';
  created_at: string;
  tables: Record<BackupTableName, Array<Record<string, unknown>>>;
}

/**
 * Captures a consistent transactional snapshot of the entire MySQL database.
 * Server-side CLI utility only — never exposed via HTTP routes.
 */
export async function exportFullDatabaseSnapshot(db: DB): Promise<FullDatabaseSnapshot> {
  const tables = {} as Record<BackupTableName, Array<Record<string, unknown>>>;

  await db.withTransaction(async (tx) => {
    for (const table of BACKUP_TABLES) {
      tables[table] = await tx.query<Record<string, unknown>>(`SELECT * FROM \`${table}\``);
    }
  });

  return {
    format: 'ledger-mysql-backup-v1',
    created_at: new Date().toISOString(),
    tables,
  };
}

export async function writeBackupFile(db: DB, outPath?: string): Promise<string> {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const targetPath = outPath
    ? path.resolve(outPath)
    : path.resolve(process.cwd(), 'backups', `ledger-backup-${stamp}.json`);

  fs.mkdirSync(path.dirname(targetPath), { recursive: true, mode: 0o700 });
  const snapshot = await exportFullDatabaseSnapshot(db);
  fs.writeFileSync(targetPath, JSON.stringify(snapshot, null, 2), {
    encoding: 'utf8',
    mode: 0o600,
  });
  return targetPath;
}

function parseArg(flag: string): string | undefined {
  const idx = process.argv.indexOf(flag);
  if (idx >= 0 && idx + 1 < process.argv.length) {
    return process.argv[idx + 1];
  }
  return undefined;
}

async function runCli() {
  const outArg = parseArg('--out');
  const db = await createDatabase();
  try {
    const file = await writeBackupFile(db, outArg);
    console.log(`[db:backup] Full MySQL backup written to ${file}`);
  } finally {
    await db.close();
  }
}

const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectRun) {
  runCli().catch((err) => {
    console.error('[db:backup] Error:', err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
