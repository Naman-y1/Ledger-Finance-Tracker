import mysql, {
  type Pool,
  type PoolConnection,
  type ResultSetHeader,
  type RowDataPacket,
} from 'mysql2/promise';
import 'dotenv/config';

export interface QueryResult {
  affectedRows: number;
}

/**
 * Async database interface backed by MySQL (`mysql2/promise`).
 */
export interface DB {
  query<T = Record<string, unknown>>(sql: string, params?: readonly unknown[]): Promise<T[]>;
  queryOne<T = Record<string, unknown>>(
    sql: string,
    params?: readonly unknown[]
  ): Promise<T | undefined>;
  execute(sql: string, params?: readonly unknown[]): Promise<QueryResult>;
  withTransaction<T>(fn: (tx: DB) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

export interface MysqlConfig {
  host: string;
  port: number;
  user: string;
  password: string;
  database: string;
}

export function getMysqlConfigFromEnv(overrides?: Partial<MysqlConfig>): MysqlConfig {
  const urlStr = process.env.DATABASE_URL;
  if (urlStr && !overrides?.database) {
    const parsed = new URL(urlStr);
    return {
      host: overrides?.host ?? (parsed.hostname || '127.0.0.1'),
      port: overrides?.port ?? (parsed.port ? Number(parsed.port) : 3306),
      user: overrides?.user ?? decodeURIComponent(parsed.username || 'root'),
      password: overrides?.password ?? decodeURIComponent(parsed.password || ''),
      database:
        overrides?.database ?? (parsed.pathname.replace(/^\//, '') || 'finance_tracker'),
    };
  }

  return {
    host: overrides?.host ?? (process.env.MYSQL_HOST || '127.0.0.1'),
    port: overrides?.port ?? Number(process.env.MYSQL_PORT || 3306),
    user: overrides?.user ?? (process.env.MYSQL_USER || 'root'),
    password: overrides?.password ?? (process.env.MYSQL_PASSWORD ?? ''),
    database: overrides?.database ?? (process.env.MYSQL_DATABASE || 'finance_tracker'),
  };
}

function wrapConnection(conn: PoolConnection): DB {
  const txDb: DB = {
    async query<T = Record<string, unknown>>(sql: string, params: readonly unknown[] = []): Promise<T[]> {
      const [rows] = await conn.query<RowDataPacket[]>(sql, [...params]);
      return rows as unknown as T[];
    },
    async queryOne<T = Record<string, unknown>>(
      sql: string,
      params: readonly unknown[] = []
    ): Promise<T | undefined> {
      const rows = await txDb.query<T>(sql, params);
      return rows[0];
    },
    async execute(sql: string, params: readonly unknown[] = []): Promise<QueryResult> {
      const [result] = await conn.query<ResultSetHeader>(sql, [...params]);
      return { affectedRows: Number(result.affectedRows ?? 0) };
    },
    async withTransaction<T>(fn: (tx: DB) => Promise<T>): Promise<T> {
      return fn(txDb);
    },
    async close(): Promise<void> {
      // Managed by outer pool
    },
  };
  return txDb;
}

export function createPoolWrapper(pool: Pool): DB {
  const db: DB = {
    async query<T = Record<string, unknown>>(sql: string, params: readonly unknown[] = []): Promise<T[]> {
      const [rows] = await pool.query<RowDataPacket[]>(sql, [...params]);
      return rows as unknown as T[];
    },
    async queryOne<T = Record<string, unknown>>(
      sql: string,
      params: readonly unknown[] = []
    ): Promise<T | undefined> {
      const rows = await db.query<T>(sql, params);
      return rows[0];
    },
    async execute(sql: string, params: readonly unknown[] = []): Promise<QueryResult> {
      const [result] = await pool.query<ResultSetHeader>(sql, [...params]);
      return { affectedRows: Number(result.affectedRows ?? 0) };
    },
    async withTransaction<T>(fn: (tx: DB) => Promise<T>): Promise<T> {
      const conn = await pool.getConnection();
      try {
        await conn.beginTransaction();
        const tx = wrapConnection(conn);
        const result = await fn(tx);
        await conn.commit();
        return result;
      } catch (err) {
        try {
          await conn.rollback();
        } catch {
          // Ignore rollback error if connection dropped
        }
        throw err;
      } finally {
        conn.release();
      }
    },
    async close(): Promise<void> {
      await pool.end();
    },
  };
  return db;
}

let singletonDb: DB | null = null;

function sanitizeIdentifier(name: string): string {
  if (!/^[a-zA-Z0-9_]+$/.test(name)) {
    throw new Error(`Invalid MySQL database identifier: ${name}`);
  }
  return name;
}

export async function createDatabase(overrides?: Partial<MysqlConfig>): Promise<DB> {
  const config = getMysqlConfigFromEnv(overrides);
  const safeDbName = sanitizeIdentifier(config.database);

  const bootstrapConn = await mysql.createConnection({
    host: config.host,
    port: config.port,
    user: config.user,
    password: config.password,
  });
  try {
    await bootstrapConn.query(
      `CREATE DATABASE IF NOT EXISTS \`${safeDbName}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`
    );
  } finally {
    await bootstrapConn.end();
  }

  const pool = mysql.createPool({
    host: config.host,
    port: config.port,
    user: config.user,
    password: config.password,
    database: safeDbName,
    waitForConnections: true,
    connectionLimit: 10,
    queueLimit: 0,
    charset: 'utf8mb4',
    decimalNumbers: true,
  });

  const db = createPoolWrapper(pool);
  await initializeSchema(db);
  return db;
}

export async function getDatabase(): Promise<DB> {
  if (!singletonDb) {
    singletonDb = await createDatabase();
  }
  return singletonDb;
}

async function hasColumn(db: DB, table: string, column: string): Promise<boolean> {
  const row = await db.queryOne<{ cnt: number }>(
    `SELECT COUNT(*) AS cnt
     FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?`,
    [table, column]
  );
  return Number(row?.cnt ?? 0) > 0;
}

async function ensureColumn(db: DB, table: string, column: string, definition: string): Promise<void> {
  if (!(await hasColumn(db, table, column))) {
    await db.execute(`ALTER TABLE \`${table}\` ADD COLUMN ${definition}`);
  }
}

async function hasIndex(db: DB, table: string, indexName: string): Promise<boolean> {
  const row = await db.queryOne<{ cnt: number }>(
    `SELECT COUNT(*) AS cnt
     FROM information_schema.STATISTICS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND INDEX_NAME = ?`,
    [table, indexName]
  );
  return Number(row?.cnt ?? 0) > 0;
}

async function ensureUniqueIndex(
  db: DB,
  table: string,
  indexName: string,
  columnSql: string
): Promise<void> {
  if (!(await hasIndex(db, table, indexName))) {
    await db.execute(
      `ALTER TABLE \`${table}\` ADD UNIQUE INDEX \`${indexName}\` (${columnSql})`
    );
  }
}

async function ensureUserIdColumn(db: DB, table: string): Promise<void> {
  if (!(await hasColumn(db, table, 'user_id'))) {
    await db.execute(
      `ALTER TABLE \`${table}\` ADD COLUMN user_id VARCHAR(36) NULL, ADD CONSTRAINT \`fk_${table}_user\` FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE`
    );
  }
}

/**
 * Multi-user ownership invariant:
 * Every user-owned table (accounts, categories, transactions, budgets, import_batches,
 * user_settings, recurring_rules, recurring_occurrences, transaction_splits, receipts,
 * savings_goals, fx_rates, categorization_rules, audit_logs, sessions, recovery_codes,
 * twofa_challenges) stores `user_id` referencing `users(id)` and checks ownership strictly
 * from the verified session on every read, edit, delete, and referenced foreign key.
 */
export async function initializeSchema(db: DB): Promise<void> {
  await db.execute(`
    CREATE TABLE IF NOT EXISTS app_meta (
      \`key\` VARCHAR(64) PRIMARY KEY,
      value TEXT NOT NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await db.execute(`
    CREATE TABLE IF NOT EXISTS users (
      id VARCHAR(36) PRIMARY KEY,
      username VARCHAR(32) NOT NULL,
      username_lower VARCHAR(32) NOT NULL UNIQUE,
      email VARCHAR(254) NULL,
      email_lower VARCHAR(254) NULL,
      password_hash VARCHAR(255) NOT NULL,
      totp_secret VARCHAR(255) NULL,
      totp_pending_secret VARCHAR(255) NULL,
      totp_enabled TINYINT NOT NULL DEFAULT 0,
      totp_last_used_step BIGINT NULL,
      created_at VARCHAR(32) NOT NULL,
      UNIQUE KEY uq_users_email_lower (email_lower)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await db.execute(`
    CREATE TABLE IF NOT EXISTS sessions (
      token_hash CHAR(64) PRIMARY KEY,
      id VARCHAR(36) NULL,
      user_id VARCHAR(36) NOT NULL,
      ip_address VARCHAR(64) NOT NULL DEFAULT '',
      user_agent VARCHAR(255) NOT NULL DEFAULT '',
      device_label VARCHAR(100) NOT NULL DEFAULT 'Unknown device',
      created_at VARCHAR(32) NOT NULL,
      expires_at VARCHAR(32) NOT NULL,
      last_seen_at VARCHAR(32) NOT NULL,
      INDEX idx_sessions_user (user_id),
      INDEX idx_sessions_id (id),
      INDEX idx_sessions_expires (expires_at),
      CONSTRAINT fk_sessions_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await db.execute(`
    CREATE TABLE IF NOT EXISTS twofa_challenges (
      token_hash CHAR(64) PRIMARY KEY,
      user_id VARCHAR(36) NOT NULL,
      failed_attempts INT NOT NULL DEFAULT 0,
      expires_at VARCHAR(32) NOT NULL,
      created_at VARCHAR(32) NOT NULL,
      INDEX idx_twofa_user (user_id),
      CONSTRAINT fk_twofa_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await db.execute(`
    CREATE TABLE IF NOT EXISTS audit_logs (
      id VARCHAR(36) PRIMARY KEY,
      user_id VARCHAR(36) NOT NULL,
      event_type VARCHAR(48) NOT NULL,
      ip_address VARCHAR(64) NOT NULL DEFAULT '',
      user_agent VARCHAR(255) NOT NULL DEFAULT '',
      detail VARCHAR(255) NOT NULL DEFAULT '',
      created_at VARCHAR(32) NOT NULL,
      INDEX idx_audit_user_created (user_id, created_at),
      CONSTRAINT fk_audit_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await db.execute(`
    CREATE TABLE IF NOT EXISTS recovery_codes (
      id VARCHAR(36) PRIMARY KEY,
      user_id VARCHAR(36) NOT NULL,
      code_hash VARCHAR(255) NOT NULL,
      used_at VARCHAR(32) NULL,
      created_at VARCHAR(32) NOT NULL,
      INDEX idx_recovery_codes_user (user_id),
      CONSTRAINT fk_recovery_codes_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await db.execute(`
    CREATE TABLE IF NOT EXISTS user_settings (
      user_id VARCHAR(36) PRIMARY KEY,
      currency VARCHAR(8) NOT NULL DEFAULT 'NPR',
      calendar_system VARCHAR(8) NOT NULL DEFAULT 'ad',
      number_format VARCHAR(16) NOT NULL DEFAULT 'standard',
      updated_at VARCHAR(32) NOT NULL,
      CONSTRAINT fk_user_settings_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await db.execute(`
    CREATE TABLE IF NOT EXISTS accounts (
      id VARCHAR(36) PRIMARY KEY,
      user_id VARCHAR(36) NULL,
      name VARCHAR(120) NOT NULL,
      type VARCHAR(16) NOT NULL,
      currency VARCHAR(8) NOT NULL DEFAULT 'NPR',
      initial_balance_minor BIGINT NOT NULL DEFAULT 0,
      is_archived TINYINT NOT NULL DEFAULT 0,
      created_at VARCHAR(32) NOT NULL,
      INDEX idx_accounts_user (user_id),
      CONSTRAINT fk_accounts_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await db.execute(`
    CREATE TABLE IF NOT EXISTS categories (
      id VARCHAR(36) PRIMARY KEY,
      user_id VARCHAR(36) NULL,
      name VARCHAR(80) NOT NULL,
      type VARCHAR(16) NOT NULL,
      color VARCHAR(16) NOT NULL,
      icon VARCHAR(40) NOT NULL,
      INDEX idx_categories_user (user_id),
      CONSTRAINT fk_categories_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await db.execute(`
    CREATE TABLE IF NOT EXISTS import_batches (
      id VARCHAR(36) PRIMARY KEY,
      user_id VARCHAR(36) NULL,
      account_id VARCHAR(36) NOT NULL,
      filename VARCHAR(255) NOT NULL,
      imported_count INT NOT NULL DEFAULT 0,
      skipped_count INT NOT NULL DEFAULT 0,
      error_count INT NOT NULL DEFAULT 0,
      created_at VARCHAR(32) NOT NULL,
      INDEX idx_import_batches_user (user_id),
      CONSTRAINT fk_import_batches_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      CONSTRAINT fk_import_batches_account FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await db.execute(`
    CREATE TABLE IF NOT EXISTS transactions (
      id VARCHAR(36) PRIMARY KEY,
      user_id VARCHAR(36) NULL,
      account_id VARCHAR(36) NOT NULL,
      category_id VARCHAR(36) NULL,
      type VARCHAR(16) NOT NULL,
      amount_minor BIGINT NOT NULL,
      date VARCHAR(10) NOT NULL,
      merchant VARCHAR(160) NOT NULL DEFAULT '',
      note TEXT NOT NULL,
      transfer_group_id VARCHAR(36) NULL,
      transfer_direction VARCHAR(8) NULL,
      is_refund TINYINT NOT NULL DEFAULT 0,
      import_batch_id VARCHAR(36) NULL,
      reconciliation_status VARCHAR(16) NOT NULL DEFAULT 'uncleared',
      tags_json TEXT NULL,
      reimbursement_status VARCHAR(16) NOT NULL DEFAULT 'none',
      reimbursement_counterparty VARCHAR(80) NOT NULL DEFAULT '',
      reimbursable_minor BIGINT NOT NULL DEFAULT 0,
      created_at VARCHAR(32) NOT NULL,
      INDEX idx_tx_user_date (user_id, date),
      INDEX idx_tx_user_account_date (user_id, account_id, date),
      INDEX idx_tx_user_category_date (user_id, category_id, date),
      INDEX idx_tx_user_transfer_group (user_id, transfer_group_id),
      INDEX idx_tx_user_import_batch (user_id, import_batch_id),
      CONSTRAINT fk_tx_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      CONSTRAINT fk_tx_account FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE RESTRICT,
      CONSTRAINT fk_tx_category FOREIGN KEY (category_id) REFERENCES categories(id) ON DELETE SET NULL,
      CONSTRAINT fk_tx_import_batch FOREIGN KEY (import_batch_id) REFERENCES import_batches(id) ON DELETE SET NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await db.execute(`
    CREATE TABLE IF NOT EXISTS budgets (
      id VARCHAR(36) PRIMARY KEY,
      user_id VARCHAR(36) NULL,
      category_id VARCHAR(36) NOT NULL,
      month CHAR(7) NOT NULL,
      limit_minor BIGINT NOT NULL,
      rollover_enabled TINYINT NOT NULL DEFAULT 0,
      UNIQUE KEY uq_budgets_category_month (category_id, month),
      INDEX idx_budgets_user_month (user_id, month),
      CONSTRAINT fk_budgets_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      CONSTRAINT fk_budgets_category FOREIGN KEY (category_id) REFERENCES categories(id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await db.execute(`
    CREATE TABLE IF NOT EXISTS transaction_splits (
      id VARCHAR(36) PRIMARY KEY,
      user_id VARCHAR(36) NOT NULL,
      transaction_id VARCHAR(36) NOT NULL,
      category_id VARCHAR(36) NULL,
      amount_minor BIGINT NOT NULL,
      note VARCHAR(240) NOT NULL DEFAULT '',
      INDEX idx_splits_tx (user_id, transaction_id),
      INDEX idx_splits_cat (user_id, category_id),
      CONSTRAINT fk_splits_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      CONSTRAINT fk_splits_tx FOREIGN KEY (transaction_id) REFERENCES transactions(id) ON DELETE CASCADE,
      CONSTRAINT fk_splits_cat FOREIGN KEY (category_id) REFERENCES categories(id) ON DELETE SET NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await db.execute(`
    CREATE TABLE IF NOT EXISTS receipts (
      id VARCHAR(36) PRIMARY KEY,
      user_id VARCHAR(36) NOT NULL,
      transaction_id VARCHAR(36) NOT NULL,
      storage_key VARCHAR(255) NOT NULL,
      original_filename VARCHAR(180) NOT NULL,
      mime_type VARCHAR(64) NOT NULL,
      size_bytes INT NOT NULL,
      created_at VARCHAR(32) NOT NULL,
      INDEX idx_receipts_tx (user_id, transaction_id),
      CONSTRAINT fk_receipts_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      CONSTRAINT fk_receipts_tx FOREIGN KEY (transaction_id) REFERENCES transactions(id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await db.execute(`
    CREATE TABLE IF NOT EXISTS recurring_rules (
      id VARCHAR(36) PRIMARY KEY,
      user_id VARCHAR(36) NOT NULL,
      name VARCHAR(100) NOT NULL,
      type VARCHAR(16) NOT NULL,
      account_id VARCHAR(36) NOT NULL,
      to_account_id VARCHAR(36) NULL,
      category_id VARCHAR(36) NULL,
      amount_minor BIGINT NOT NULL,
      merchant VARCHAR(160) NOT NULL DEFAULT '',
      note TEXT NOT NULL,
      frequency VARCHAR(16) NOT NULL,
      interval_count INT NOT NULL DEFAULT 1,
      day_of_month INT NULL,
      is_last_day_of_month TINYINT NOT NULL DEFAULT 0,
      day_of_week INT NULL,
      start_date VARCHAR(10) NOT NULL,
      end_date VARCHAR(10) NULL,
      next_due_date VARCHAR(10) NOT NULL,
      post_mode VARCHAR(16) NOT NULL DEFAULT 'review',
      is_active TINYINT NOT NULL DEFAULT 1,
      created_at VARCHAR(32) NOT NULL,
      INDEX idx_recurring_user_due (user_id, is_active, next_due_date),
      CONSTRAINT fk_rec_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      CONSTRAINT fk_rec_account FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE CASCADE,
      CONSTRAINT fk_rec_to_account FOREIGN KEY (to_account_id) REFERENCES accounts(id) ON DELETE SET NULL,
      CONSTRAINT fk_rec_category FOREIGN KEY (category_id) REFERENCES categories(id) ON DELETE SET NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await db.execute(`
    CREATE TABLE IF NOT EXISTS recurring_occurrences (
      id VARCHAR(36) PRIMARY KEY,
      user_id VARCHAR(36) NOT NULL,
      rule_id VARCHAR(36) NOT NULL,
      due_date VARCHAR(10) NOT NULL,
      amount_minor BIGINT NOT NULL,
      merchant VARCHAR(160) NOT NULL DEFAULT '',
      note TEXT NOT NULL,
      category_id VARCHAR(36) NULL,
      status VARCHAR(16) NOT NULL DEFAULT 'pending',
      posted_transaction_id VARCHAR(36) NULL,
      created_at VARCHAR(32) NOT NULL,
      UNIQUE KEY uq_rec_occ_rule_due (rule_id, due_date),
      INDEX idx_rec_occ_user_status (user_id, status, due_date),
      CONSTRAINT fk_rec_occ_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      CONSTRAINT fk_rec_occ_rule FOREIGN KEY (rule_id) REFERENCES recurring_rules(id) ON DELETE CASCADE,
      CONSTRAINT fk_rec_occ_cat FOREIGN KEY (category_id) REFERENCES categories(id) ON DELETE SET NULL,
      CONSTRAINT fk_rec_occ_tx FOREIGN KEY (posted_transaction_id) REFERENCES transactions(id) ON DELETE SET NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await db.execute(`
    CREATE TABLE IF NOT EXISTS savings_goals (
      id VARCHAR(36) PRIMARY KEY,
      user_id VARCHAR(36) NOT NULL,
      name VARCHAR(100) NOT NULL,
      target_minor BIGINT NOT NULL,
      saved_minor BIGINT NOT NULL DEFAULT 0,
      deadline_date VARCHAR(10) NULL,
      linked_account_id VARCHAR(36) NULL,
      color VARCHAR(16) NOT NULL DEFAULT '#15803d',
      note VARCHAR(300) NOT NULL DEFAULT '',
      is_completed TINYINT NOT NULL DEFAULT 0,
      created_at VARCHAR(32) NOT NULL,
      INDEX idx_goals_user (user_id),
      CONSTRAINT fk_goals_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      CONSTRAINT fk_goals_account FOREIGN KEY (linked_account_id) REFERENCES accounts(id) ON DELETE SET NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await db.execute(`
    CREATE TABLE IF NOT EXISTS fx_rates (
      id VARCHAR(36) PRIMARY KEY,
      user_id VARCHAR(36) NOT NULL,
      from_currency VARCHAR(8) NOT NULL,
      to_currency VARCHAR(8) NOT NULL,
      rate_micros BIGINT NOT NULL,
      effective_date VARCHAR(10) NOT NULL,
      created_at VARCHAR(32) NOT NULL,
      UNIQUE KEY uq_fx_pair_date (user_id, from_currency, to_currency, effective_date),
      INDEX idx_fx_user_pair (user_id, from_currency, to_currency, effective_date),
      CONSTRAINT fk_fx_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await db.execute(`
    CREATE TABLE IF NOT EXISTS categorization_rules (
      id VARCHAR(36) PRIMARY KEY,
      user_id VARCHAR(36) NOT NULL,
      name VARCHAR(80) NOT NULL,
      match_field VARCHAR(16) NOT NULL DEFAULT 'merchant',
      match_type VARCHAR(16) NOT NULL DEFAULT 'contains',
      pattern VARCHAR(120) NOT NULL,
      tx_type VARCHAR(16) NOT NULL DEFAULT 'any',
      category_id VARCHAR(36) NULL,
      tag VARCHAR(32) NOT NULL DEFAULT '',
      priority INT NOT NULL DEFAULT 100,
      is_active TINYINT NOT NULL DEFAULT 1,
      created_at VARCHAR(32) NOT NULL,
      INDEX idx_cat_rules_user (user_id, is_active, priority),
      CONSTRAINT fk_cat_rules_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      CONSTRAINT fk_cat_rules_cat FOREIGN KEY (category_id) REFERENCES categories(id) ON DELETE SET NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  // Safe idempotent column migrations for existing MySQL tables
  await ensureUserIdColumn(db, 'accounts');
  await ensureUserIdColumn(db, 'categories');
  await ensureUserIdColumn(db, 'import_batches');
  await ensureUserIdColumn(db, 'transactions');
  await ensureUserIdColumn(db, 'budgets');

  await ensureColumn(db, 'users', 'email', 'email VARCHAR(254) NULL');
  await ensureColumn(db, 'users', 'email_lower', 'email_lower VARCHAR(254) NULL');
  await ensureUniqueIndex(db, 'users', 'uq_users_email_lower', 'email_lower');
  await ensureColumn(db, 'users', 'totp_secret', 'totp_secret VARCHAR(255) NULL');
  await ensureColumn(db, 'users', 'totp_pending_secret', 'totp_pending_secret VARCHAR(255) NULL');
  await ensureColumn(db, 'users', 'totp_enabled', 'totp_enabled TINYINT NOT NULL DEFAULT 0');
  await ensureColumn(db, 'users', 'totp_last_used_step', 'totp_last_used_step BIGINT NULL');
  await ensureColumn(db, 'twofa_challenges', 'failed_attempts', 'failed_attempts INT NOT NULL DEFAULT 0');

  await ensureColumn(db, 'sessions', 'id', 'id VARCHAR(36) NULL');
  await ensureColumn(db, 'sessions', 'ip_address', "ip_address VARCHAR(64) NOT NULL DEFAULT ''");
  await ensureColumn(db, 'sessions', 'user_agent', "user_agent VARCHAR(255) NOT NULL DEFAULT ''");
  await ensureColumn(db, 'sessions', 'device_label', "device_label VARCHAR(100) NOT NULL DEFAULT 'Unknown device'");

  await ensureColumn(db, 'user_settings', 'calendar_system', "calendar_system VARCHAR(8) NOT NULL DEFAULT 'ad'");
  await ensureColumn(db, 'user_settings', 'number_format', "number_format VARCHAR(16) NOT NULL DEFAULT 'standard'");

  await ensureColumn(db, 'transactions', 'reconciliation_status', "reconciliation_status VARCHAR(16) NOT NULL DEFAULT 'uncleared'");
  await ensureColumn(db, 'transactions', 'tags_json', 'tags_json TEXT NULL');
  await ensureColumn(db, 'transactions', 'reimbursement_status', "reimbursement_status VARCHAR(16) NOT NULL DEFAULT 'none'");
  await ensureColumn(db, 'transactions', 'reimbursement_counterparty', "reimbursement_counterparty VARCHAR(80) NOT NULL DEFAULT ''");
  await ensureColumn(db, 'transactions', 'reimbursable_minor', 'reimbursable_minor BIGINT NOT NULL DEFAULT 0');
}

export async function withTransaction<T>(
  db: DB,
  fn: (tx: DB) => Promise<T>
): Promise<T> {
  return db.withTransaction(fn);
}
