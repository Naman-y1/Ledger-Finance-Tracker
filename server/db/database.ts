import mysql, { type Pool, type PoolConnection, type ResultSetHeader, type RowDataPacket } from 'mysql2/promise';
import 'dotenv/config';

export interface QueryResult {
  affectedRows: number;
}

/**
 * Async database interface backed by MySQL (`mysql2/promise`).
 * Shared by both connection-pool queries and transactional connections.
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
      // Already inside an active transaction on this connection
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

  // Ensure the target database exists before initializing the pool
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

async function ensureUserIdColumn(db: DB, table: string): Promise<void> {
  if (!(await hasColumn(db, table, 'user_id'))) {
    await db.execute(
      `ALTER TABLE \`${table}\` ADD COLUMN user_id VARCHAR(36) NULL, ADD CONSTRAINT \`fk_${table}_user\` FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE`
    );
  }
}

/**
 * Multi-user ownership invariant:
 * Every user-owned domain table (accounts, categories, transactions, budgets,
 * import_batches, user_settings — and all future features such as goals,
 * recurring items, and receipts) MUST store a `user_id` referencing `users(id)`
 * and filter every read, edit, delete, and referenced-ID check by the session's `user_id`.
 *
 * Pre-existing legacy rows remain `user_id IS NULL` (invisible to all accounts)
 * until explicitly claimed via `npm run claim-data -- --username <owner>`.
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
      password_hash VARCHAR(255) NOT NULL,
      created_at VARCHAR(32) NOT NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await db.execute(`
    CREATE TABLE IF NOT EXISTS sessions (
      token_hash CHAR(64) PRIMARY KEY,
      user_id VARCHAR(36) NOT NULL,
      created_at VARCHAR(32) NOT NULL,
      expires_at VARCHAR(32) NOT NULL,
      last_seen_at VARCHAR(32) NOT NULL,
      INDEX idx_sessions_user (user_id),
      INDEX idx_sessions_expires (expires_at),
      CONSTRAINT fk_sessions_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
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
      is_archived TINYINT(1) NOT NULL DEFAULT 0,
      created_at VARCHAR(32) NOT NULL,
      INDEX idx_accounts_user (user_id),
      CONSTRAINT chk_accounts_type CHECK (type IN ('cash', 'bank', 'card', 'savings')),
      CONSTRAINT chk_accounts_archived CHECK (is_archived IN (0, 1)),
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
      CONSTRAINT chk_categories_type CHECK (type IN ('income', 'expense')),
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
      is_refund TINYINT(1) NOT NULL DEFAULT 0,
      import_batch_id VARCHAR(36) NULL,
      created_at VARCHAR(32) NOT NULL,
      INDEX idx_tx_user_date (user_id, date),
      INDEX idx_tx_user_account_date (user_id, account_id, date),
      INDEX idx_tx_user_category_date (user_id, category_id, date),
      INDEX idx_tx_user_transfer_group (user_id, transfer_group_id),
      INDEX idx_tx_user_import_batch (user_id, import_batch_id),
      CONSTRAINT chk_tx_type CHECK (type IN ('income', 'expense', 'transfer')),
      CONSTRAINT chk_tx_amount CHECK (amount_minor > 0),
      CONSTRAINT chk_tx_direction CHECK (transfer_direction IS NULL OR transfer_direction IN ('out', 'in')),
      CONSTRAINT chk_tx_refund_bool CHECK (is_refund IN (0, 1)),
      CONSTRAINT chk_tx_refund_type CHECK (is_refund = 0 OR type = 'expense'),
      CONSTRAINT chk_tx_transfer_shape CHECK (
        (type = 'transfer' AND transfer_group_id IS NOT NULL AND transfer_direction IN ('out', 'in') AND is_refund = 0)
        OR
        (type != 'transfer' AND transfer_group_id IS NULL AND transfer_direction IS NULL)
      ),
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
      rollover_enabled TINYINT(1) NOT NULL DEFAULT 0,
      UNIQUE KEY uq_budgets_category_month (category_id, month),
      INDEX idx_budgets_user_month (user_id, month),
      CONSTRAINT chk_budgets_limit CHECK (limit_minor >= 0),
      CONSTRAINT chk_budgets_rollover CHECK (rollover_enabled IN (0, 1)),
      CONSTRAINT fk_budgets_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      CONSTRAINT fk_budgets_category FOREIGN KEY (category_id) REFERENCES categories(id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  // Ensure user_id exists if upgrading pre-existing MySQL tables
  await ensureUserIdColumn(db, 'accounts');
  await ensureUserIdColumn(db, 'categories');
  await ensureUserIdColumn(db, 'import_batches');
  await ensureUserIdColumn(db, 'transactions');
  await ensureUserIdColumn(db, 'budgets');
}

export async function withTransaction<T>(
  db: DB,
  fn: (tx: DB) => Promise<T>
): Promise<T> {
  return db.withTransaction(fn);
}
