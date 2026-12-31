import crypto from 'node:crypto';
import mysql from 'mysql2/promise';
import { createDatabase, getMysqlConfigFromEnv, type DB, type QueryResult } from '../../server/db/database.js';

export interface TestDbHandle {
  db: DB;
  mode: 'mysql' | 'in-memory-fallback';
  cleanup: () => Promise<void>;
}

function adaptMysqlQueryForTestEngine(sql: string): string {
  let s = sql.trim();

  if (/ON\s+DUPLICATE\s+KEY\s+UPDATE/i.test(s)) {
    if (/INTO\s+`?budgets`?/i.test(s)) {
      s = s.replace(
        /ON\s+DUPLICATE\s+KEY\s+UPDATE([\s\S]*)$/i,
        (_m, updates: string) =>
          `ON CONFLICT(category_id, month) DO UPDATE SET${updates.replace(/VALUES\((\w+)\)/gi, 'excluded.$1')}`
      );
    } else if (/INTO\s+`?user_settings`?/i.test(s)) {
      s = s.replace(
        /ON\s+DUPLICATE\s+KEY\s+UPDATE([\s\S]*)$/i,
        (_m, updates: string) =>
          `ON CONFLICT(user_id) DO UPDATE SET${updates.replace(/VALUES\((\w+)\)/gi, 'excluded.$1')}`
      );
    } else if (/INTO\s+`?fx_rates`?/i.test(s)) {
      s = s.replace(
        /ON\s+DUPLICATE\s+KEY\s+UPDATE([\s\S]*)$/i,
        (_m, updates: string) =>
          `ON CONFLICT(user_id, from_currency, to_currency, effective_date) DO UPDATE SET${updates.replace(/VALUES\((\w+)\)/gi, 'excluded.$1')}`
      );
    }
  }

  s = s.replace(/\bINSERT\s+IGNORE\s+INTO\b/gi, 'INSERT OR IGNORE INTO');
  return s;
}

async function createInMemoryTestDb(): Promise<TestDbHandle> {
  const { DatabaseSync } = await import('node:sqlite');
  const raw = new DatabaseSync(':memory:');
  raw.exec('PRAGMA foreign_keys = ON;');

  raw.exec(`
    CREATE TABLE app_meta (\`key\` TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE users (
      id TEXT PRIMARY KEY,
      username TEXT NOT NULL,
      username_lower TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      totp_secret TEXT NULL,
      totp_pending_secret TEXT NULL,
      totp_enabled INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );
    CREATE TABLE sessions (
      token_hash TEXT PRIMARY KEY,
      id TEXT NULL,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      ip_address TEXT NOT NULL DEFAULT '',
      user_agent TEXT NOT NULL DEFAULT '',
      device_label TEXT NOT NULL DEFAULT 'Unknown device',
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      last_seen_at TEXT NOT NULL
    );
    CREATE TABLE twofa_challenges (
      token_hash TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE TABLE audit_logs (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      event_type TEXT NOT NULL,
      ip_address TEXT NOT NULL DEFAULT '',
      user_agent TEXT NOT NULL DEFAULT '',
      detail TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );
    CREATE TABLE recovery_codes (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      code_hash TEXT NOT NULL,
      used_at TEXT NULL,
      created_at TEXT NOT NULL
    );
    CREATE TABLE user_settings (
      user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      currency TEXT NOT NULL DEFAULT 'NPR',
      calendar_system TEXT NOT NULL DEFAULT 'ad',
      number_format TEXT NOT NULL DEFAULT 'standard',
      updated_at TEXT NOT NULL
    );
    CREATE TABLE accounts (
      id TEXT PRIMARY KEY,
      user_id TEXT NULL REFERENCES users(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      type TEXT NOT NULL CHECK (type IN ('cash', 'bank', 'card', 'savings')),
      currency TEXT NOT NULL DEFAULT 'NPR',
      initial_balance_minor INTEGER NOT NULL DEFAULT 0,
      is_archived INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );
    CREATE TABLE categories (
      id TEXT PRIMARY KEY,
      user_id TEXT NULL REFERENCES users(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      type TEXT NOT NULL CHECK (type IN ('income', 'expense')),
      color TEXT NOT NULL,
      icon TEXT NOT NULL
    );
    CREATE TABLE import_batches (
      id TEXT PRIMARY KEY,
      user_id TEXT NULL REFERENCES users(id) ON DELETE CASCADE,
      account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
      filename TEXT NOT NULL,
      imported_count INTEGER NOT NULL DEFAULT 0,
      skipped_count INTEGER NOT NULL DEFAULT 0,
      error_count INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );
    CREATE TABLE transactions (
      id TEXT PRIMARY KEY,
      user_id TEXT NULL REFERENCES users(id) ON DELETE CASCADE,
      account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE RESTRICT,
      category_id TEXT NULL REFERENCES categories(id) ON DELETE SET NULL,
      type TEXT NOT NULL CHECK (type IN ('income', 'expense', 'transfer')),
      amount_minor INTEGER NOT NULL CHECK (amount_minor > 0),
      date TEXT NOT NULL,
      merchant TEXT NOT NULL DEFAULT '',
      note TEXT NOT NULL DEFAULT '',
      transfer_group_id TEXT NULL,
      transfer_direction TEXT NULL,
      is_refund INTEGER NOT NULL DEFAULT 0,
      import_batch_id TEXT NULL REFERENCES import_batches(id) ON DELETE SET NULL,
      reconciliation_status TEXT NOT NULL DEFAULT 'uncleared',
      tags_json TEXT NULL,
      reimbursement_status TEXT NOT NULL DEFAULT 'none',
      reimbursement_counterparty TEXT NOT NULL DEFAULT '',
      reimbursable_minor INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );
    CREATE TABLE budgets (
      id TEXT PRIMARY KEY,
      user_id TEXT NULL REFERENCES users(id) ON DELETE CASCADE,
      category_id TEXT NOT NULL REFERENCES categories(id) ON DELETE CASCADE,
      month TEXT NOT NULL,
      limit_minor INTEGER NOT NULL,
      rollover_enabled INTEGER NOT NULL DEFAULT 0,
      UNIQUE (category_id, month)
    );
    CREATE TABLE transaction_splits (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      transaction_id TEXT NOT NULL REFERENCES transactions(id) ON DELETE CASCADE,
      category_id TEXT NULL REFERENCES categories(id) ON DELETE SET NULL,
      amount_minor INTEGER NOT NULL,
      note TEXT NOT NULL DEFAULT ''
    );
    CREATE TABLE receipts (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      transaction_id TEXT NOT NULL REFERENCES transactions(id) ON DELETE CASCADE,
      storage_key TEXT NOT NULL,
      original_filename TEXT NOT NULL,
      mime_type TEXT NOT NULL,
      size_bytes INTEGER NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE TABLE recurring_rules (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      type TEXT NOT NULL,
      account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
      to_account_id TEXT NULL REFERENCES accounts(id) ON DELETE SET NULL,
      category_id TEXT NULL REFERENCES categories(id) ON DELETE SET NULL,
      amount_minor INTEGER NOT NULL,
      merchant TEXT NOT NULL DEFAULT '',
      note TEXT NOT NULL DEFAULT '',
      frequency TEXT NOT NULL,
      interval_count INTEGER NOT NULL DEFAULT 1,
      day_of_month INTEGER NULL,
      is_last_day_of_month INTEGER NOT NULL DEFAULT 0,
      day_of_week INTEGER NULL,
      start_date TEXT NOT NULL,
      end_date TEXT NULL,
      next_due_date TEXT NOT NULL,
      post_mode TEXT NOT NULL DEFAULT 'review',
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL
    );
    CREATE TABLE recurring_occurrences (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      rule_id TEXT NOT NULL REFERENCES recurring_rules(id) ON DELETE CASCADE,
      due_date TEXT NOT NULL,
      amount_minor INTEGER NOT NULL,
      merchant TEXT NOT NULL DEFAULT '',
      note TEXT NOT NULL DEFAULT '',
      category_id TEXT NULL REFERENCES categories(id) ON DELETE SET NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      posted_transaction_id TEXT NULL REFERENCES transactions(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL,
      UNIQUE (rule_id, due_date)
    );
    CREATE TABLE savings_goals (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      target_minor INTEGER NOT NULL,
      saved_minor INTEGER NOT NULL DEFAULT 0,
      deadline_date TEXT NULL,
      linked_account_id TEXT NULL REFERENCES accounts(id) ON DELETE SET NULL,
      color TEXT NOT NULL DEFAULT '#15803d',
      note TEXT NOT NULL DEFAULT '',
      is_completed INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );
    CREATE TABLE fx_rates (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      from_currency TEXT NOT NULL,
      to_currency TEXT NOT NULL,
      rate_micros INTEGER NOT NULL,
      effective_date TEXT NOT NULL,
      created_at TEXT NOT NULL,
      UNIQUE (user_id, from_currency, to_currency, effective_date)
    );
    CREATE TABLE categorization_rules (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      match_field TEXT NOT NULL DEFAULT 'merchant',
      match_type TEXT NOT NULL DEFAULT 'contains',
      pattern TEXT NOT NULL,
      tx_type TEXT NOT NULL DEFAULT 'any',
      category_id TEXT NULL REFERENCES categories(id) ON DELETE SET NULL,
      tag TEXT NOT NULL DEFAULT '',
      priority INTEGER NOT NULL DEFAULT 100,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL
    );
  `);

  let inTx = false;
  const toParams = (params: readonly unknown[]) =>
    params.map((p) => (p === undefined ? null : (p as string | number | null)));

  const db: DB = {
    async query<T = Record<string, unknown>>(sql: string, params: readonly unknown[] = []): Promise<T[]> {
      const adapted = adaptMysqlQueryForTestEngine(sql);
      return raw.prepare(adapted).all(...toParams(params)) as unknown as T[];
    },
    async queryOne<T = Record<string, unknown>>(
      sql: string,
      params: readonly unknown[] = []
    ): Promise<T | undefined> {
      const adapted = adaptMysqlQueryForTestEngine(sql);
      return raw.prepare(adapted).get(...toParams(params)) as unknown as T | undefined;
    },
    async execute(sql: string, params: readonly unknown[] = []): Promise<QueryResult> {
      const adapted = adaptMysqlQueryForTestEngine(sql);
      const res = raw.prepare(adapted).run(...toParams(params));
      return { affectedRows: Number(res.changes ?? 0) };
    },
    async withTransaction<T>(fn: (tx: DB) => Promise<T>): Promise<T> {
      if (inTx) return fn(db);
      inTx = true;
      raw.exec('BEGIN IMMEDIATE;');
      try {
        const res = await fn(db);
        raw.exec('COMMIT;');
        return res;
      } catch (err) {
        try {
          raw.exec('ROLLBACK;');
        } catch {
          // ignore
        }
        throw err;
      } finally {
        inTx = false;
      }
    },
    async close(): Promise<void> {
      raw.close();
    },
  };

  return {
    db,
    mode: 'in-memory-fallback',
    cleanup: async () => {
      raw.close();
    },
  };
}

export async function createTestDb(): Promise<TestDbHandle> {
  const requireMysql = process.env.REQUIRE_MYSQL_TESTS === '1';
  const config = getMysqlConfigFromEnv();
  const tempDbName = `ledger_test_${crypto.randomBytes(6).toString('hex')}`;

  try {
    const probe = await mysql.createConnection({
      host: config.host,
      port: config.port,
      user: config.user,
      password: config.password,
      connectTimeout: 800,
    });
    await probe.end();

    const db = await createDatabase({ ...config, database: tempDbName });
    return {
      db,
      mode: 'mysql',
      cleanup: async () => {
        await db.close();
        const dropConn = await mysql.createConnection({
          host: config.host,
          port: config.port,
          user: config.user,
          password: config.password,
        });
        try {
          await dropConn.query(`DROP DATABASE IF EXISTS \`${tempDbName}\``);
        } finally {
          await dropConn.end();
        }
      },
    };
  } catch (err) {
    if (requireMysql) {
      throw err;
    }
    return createInMemoryTestDb();
  }
}
