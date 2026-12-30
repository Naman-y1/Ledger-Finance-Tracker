import crypto from 'node:crypto';
import mysql from 'mysql2/promise';
import { createDatabase, getMysqlConfigFromEnv, type DB, type QueryResult } from '../../server/db/database.js';

export interface TestDbHandle {
  db: DB;
  mode: 'mysql' | 'in-memory-fallback';
  cleanup: () => Promise<void>;
}

/**
 * Translates the small subset of MySQL-specific upsert syntax used by our services
 * when running the offline in-memory test harness (only used if no local MySQL
 * server is reachable during unit/CI runs).
 */
function adaptMysqlQueryForTestEngine(sql: string): string {
  let s = sql.trim();

  // Handle `INSERT INTO budgets (...) VALUES (...) ON DUPLICATE KEY UPDATE ...`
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
    }
  }

  s = s.replace(/\bINSERT\s+IGNORE\s+INTO\b/gi, 'INSERT OR IGNORE INTO');
  return s;
}

async function createInMemoryTestDb(): Promise<TestDbHandle> {
  // Loaded dynamically only inside tests when a live MySQL instance is unavailable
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
      created_at TEXT NOT NULL
    );
    CREATE TABLE sessions (
      token_hash TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      last_seen_at TEXT NOT NULL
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
      updated_at TEXT NOT NULL
    );
    CREATE TABLE accounts (
      id TEXT PRIMARY KEY,
      user_id TEXT NULL REFERENCES users(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      type TEXT NOT NULL CHECK (type IN ('cash', 'bank', 'card', 'savings')),
      currency TEXT NOT NULL DEFAULT 'NPR',
      initial_balance_minor INTEGER NOT NULL DEFAULT 0,
      is_archived INTEGER NOT NULL DEFAULT 0 CHECK (is_archived IN (0, 1)),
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
      transfer_direction TEXT NULL CHECK (transfer_direction IS NULL OR transfer_direction IN ('out', 'in')),
      is_refund INTEGER NOT NULL DEFAULT 0 CHECK (is_refund IN (0, 1)),
      import_batch_id TEXT NULL REFERENCES import_batches(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL,
      CHECK (
        (type = 'transfer' AND transfer_group_id IS NOT NULL AND transfer_direction IN ('out', 'in') AND is_refund = 0)
        OR
        (type != 'transfer' AND transfer_group_id IS NULL AND transfer_direction IS NULL)
      ),
      CHECK (is_refund = 0 OR type = 'expense')
    );
    CREATE TABLE budgets (
      id TEXT PRIMARY KEY,
      user_id TEXT NULL REFERENCES users(id) ON DELETE CASCADE,
      category_id TEXT NOT NULL REFERENCES categories(id) ON DELETE CASCADE,
      month TEXT NOT NULL,
      limit_minor INTEGER NOT NULL CHECK (limit_minor >= 0),
      rollover_enabled INTEGER NOT NULL DEFAULT 0 CHECK (rollover_enabled IN (0, 1)),
      UNIQUE (category_id, month)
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

/**
 * Connects to a temporary isolated MySQL database if a MySQL server is reachable
 * (or when REQUIRE_MYSQL_TESTS=1 is set). Falls back to the in-memory test driver
 * when running in an offline environment without a local MySQL daemon.
 */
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
