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
  'recurring_occurrences',
  'recurring_rules',
  'receipts',
  'transaction_splits',
  'categorization_rules',
  'fx_rates',
  'savings_goals',
  'transactions',
  'budgets',
  'import_batches',
  'accounts',
  'categories',
  'user_settings',
  'recovery_codes',
  'audit_logs',
  'twofa_challenges',
  'sessions',
  'users',
  'app_meta',
];

const TABLE_COLUMNS: Record<BackupTableName, readonly string[]> = {
  app_meta: ['key', 'value'],
  users: [
    'id',
    'username',
    'username_lower',
    'email',
    'email_lower',
    'password_hash',
    'totp_secret',
    'totp_pending_secret',
    'totp_enabled',
    'totp_last_used_step',
    'created_at',
  ],
  sessions: [
    'token_hash',
    'id',
    'user_id',
    'ip_address',
    'user_agent',
    'device_label',
    'created_at',
    'expires_at',
    'last_seen_at',
  ],
  twofa_challenges: ['token_hash', 'user_id', 'expires_at', 'created_at'],
  audit_logs: ['id', 'user_id', 'event_type', 'ip_address', 'user_agent', 'detail', 'created_at'],
  recovery_codes: ['id', 'user_id', 'code_hash', 'used_at', 'created_at'],
  user_settings: ['user_id', 'currency', 'calendar_system', 'number_format', 'updated_at'],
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
    'reconciliation_status',
    'tags_json',
    'reimbursement_status',
    'reimbursement_counterparty',
    'reimbursable_minor',
    'created_at',
  ],
  budgets: ['id', 'user_id', 'category_id', 'month', 'limit_minor', 'rollover_enabled'],
  transaction_splits: ['id', 'user_id', 'transaction_id', 'category_id', 'amount_minor', 'note'],
  receipts: [
    'id',
    'user_id',
    'transaction_id',
    'storage_key',
    'original_filename',
    'mime_type',
    'size_bytes',
    'created_at',
  ],
  recurring_rules: [
    'id',
    'user_id',
    'name',
    'type',
    'account_id',
    'to_account_id',
    'category_id',
    'amount_minor',
    'merchant',
    'note',
    'frequency',
    'interval_count',
    'day_of_month',
    'is_last_day_of_month',
    'day_of_week',
    'start_date',
    'end_date',
    'next_due_date',
    'post_mode',
    'is_active',
    'created_at',
  ],
  recurring_occurrences: [
    'id',
    'user_id',
    'rule_id',
    'due_date',
    'amount_minor',
    'merchant',
    'note',
    'category_id',
    'status',
    'posted_transaction_id',
    'created_at',
  ],
  savings_goals: [
    'id',
    'user_id',
    'name',
    'target_minor',
    'saved_minor',
    'deadline_date',
    'linked_account_id',
    'color',
    'note',
    'is_completed',
    'created_at',
  ],
  fx_rates: [
    'id',
    'user_id',
    'from_currency',
    'to_currency',
    'rate_micros',
    'effective_date',
    'created_at',
  ],
  categorization_rules: [
    'id',
    'user_id',
    'name',
    'match_field',
    'match_type',
    'pattern',
    'tx_type',
    'category_id',
    'tag',
    'priority',
    'is_active',
    'created_at',
  ],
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
    console.error('Usage: npm run db:restore -- --file backups/<backup-file>.json --yes');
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
