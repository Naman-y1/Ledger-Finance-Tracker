import crypto from 'node:crypto';
import type { Request, Response } from 'express';
import type { DB } from '../db/database.js';
import { seedDefaultCategoriesForUser } from '../db/seed.js';
import type { AuthUser, SupportedCurrency } from '../../shared/types.js';

export const SESSION_COOKIE_NAME = 'ledger_session';
export const SESSION_TTL_SECONDS = 14 * 24 * 60 * 60; // 14 days
const RECOVERY_CODE_COUNT = 8;
const RECOVERY_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';

const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const SCRYPT_KEYLEN = 64;
const SCRYPT_MAXMEM = 64 * 1024 * 1024;

// Precomputed valid scrypt format string used to equalize timing when a username is not found
const DUMMY_SALT_HEX = '0123456789abcdef0123456789abcdef';
const DUMMY_HASH = `scrypt$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${DUMMY_SALT_HEX}$${crypto
  .scryptSync('dummy-timing-guard', Buffer.from(DUMMY_SALT_HEX, 'hex'), SCRYPT_KEYLEN, {
    N: SCRYPT_N,
    r: SCRYPT_R,
    p: SCRYPT_P,
    maxmem: SCRYPT_MAXMEM,
  })
  .toString('hex')}`;

export class AuthError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function scryptAsync(
  secret: string,
  salt: Buffer,
  keylen: number,
  options: crypto.ScryptOptions
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    crypto.scrypt(secret, salt, keylen, options, (err, derived) => {
      if (err) reject(err);
      else resolve(derived);
    });
  });
}

export async function hashSecret(secret: string): Promise<string> {
  const salt = crypto.randomBytes(16);
  const derived = await scryptAsync(secret, salt, SCRYPT_KEYLEN, {
    N: SCRYPT_N,
    r: SCRYPT_R,
    p: SCRYPT_P,
    maxmem: SCRYPT_MAXMEM,
  });
  return `scrypt$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${salt.toString('hex')}$${derived.toString('hex')}`;
}

export async function verifySecret(secret: string, stored: string): Promise<boolean> {
  const parts = stored.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const N = Number(parts[1]);
  const r = Number(parts[2]);
  const p = Number(parts[3]);
  const salt = Buffer.from(parts[4], 'hex');
  const expected = Buffer.from(parts[5], 'hex');
  if (!Number.isFinite(N) || !Number.isFinite(r) || !Number.isFinite(p) || expected.length === 0) {
    return false;
  }

  const derived = await scryptAsync(secret, salt, expected.length, {
    N,
    r,
    p,
    maxmem: SCRYPT_MAXMEM,
  });
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

export function hashSessionToken(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken).digest('hex');
}

export function normalizeRecoveryCode(raw: string): string {
  return raw.toUpperCase().replace(/[^A-Z0-9]/g, '');
}

function generateOneRecoveryCode(): string {
  const bytes = crypto.randomBytes(16);
  let chars = '';
  for (let i = 0; i < 16; i++) {
    chars += RECOVERY_ALPHABET[bytes[i] % RECOVERY_ALPHABET.length];
  }
  return `${chars.slice(0, 4)}-${chars.slice(4, 8)}-${chars.slice(8, 12)}-${chars.slice(12, 16)}`;
}

async function generateHashedRecoveryCodes(): Promise<
  Array<{ plain: string; hash: string }>
> {
  const codes: Array<{ plain: string; hash: string }> = [];
  for (let i = 0; i < RECOVERY_CODE_COUNT; i++) {
    const plain = generateOneRecoveryCode();
    const hash = await hashSecret(normalizeRecoveryCode(plain));
    codes.push({ plain, hash });
  }
  return codes;
}

export function parseCookies(header?: string): Record<string, string> {
  const result: Record<string, string> = {};
  if (!header) return result;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const value = part.slice(idx + 1).trim();
    if (!key) continue;
    try {
      result[key] = decodeURIComponent(value);
    } catch {
      result[key] = value;
    }
  }
  return result;
}

function shouldUseSecureCookie(req: Request): boolean {
  if (process.env.COOKIE_SECURE === 'true') return true;
  if (process.env.COOKIE_SECURE === 'false') return false;
  return Boolean(req.secure || req.headers['x-forwarded-proto'] === 'https');
}

export function setSessionCookie(req: Request, res: Response, token: string): void {
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Strict',
    `Max-Age=${SESSION_TTL_SECONDS}`,
  ];
  if (shouldUseSecureCookie(req)) {
    parts.push('Secure');
  }
  res.setHeader('Set-Cookie', parts.join('; '));
}

export function clearSessionCookie(req: Request, res: Response): void {
  const parts = [
    `${SESSION_COOKIE_NAME}=`,
    'Path=/',
    'HttpOnly',
    'SameSite=Strict',
    'Max-Age=0',
    'Expires=Thu, 01 Jan 1970 00:00:00 GMT',
  ];
  if (shouldUseSecureCookie(req)) {
    parts.push('Secure');
  }
  res.setHeader('Set-Cookie', parts.join('; '));
}

async function countUnusedRecoveryCodes(db: DB, userId: string): Promise<number> {
  const row = await db.queryOne<{ count: number }>(
    'SELECT COUNT(*) AS count FROM recovery_codes WHERE user_id = ? AND used_at IS NULL',
    [userId]
  );
  return Number(row?.count ?? 0);
}

async function getAuthUserRecord(db: DB, userId: string): Promise<AuthUser | null> {
  const row = await db.queryOne<{ id: string; username: string; created_at: string }>(
    'SELECT id, username, created_at FROM users WHERE id = ?',
    [userId]
  );
  if (!row) return null;
  return {
    id: row.id,
    username: row.username,
    created_at: row.created_at,
    remaining_recovery_codes: await countUnusedRecoveryCodes(db, row.id),
  };
}

async function insertSessionRow(db: DB, userId: string, now: Date = new Date()): Promise<string> {
  const rawToken = crypto.randomBytes(32).toString('base64url');
  const tokenHash = hashSessionToken(rawToken);
  const createdAt = now.toISOString();
  const expiresAt = new Date(now.getTime() + SESSION_TTL_SECONDS * 1000).toISOString();

  await db.execute(
    `INSERT INTO sessions (token_hash, user_id, created_at, expires_at, last_seen_at)
     VALUES (?, ?, ?, ?, ?)`,
    [tokenHash, userId, createdAt, expiresAt, createdAt]
  );

  return rawToken;
}

export async function lookupSession(db: DB, rawToken: string): Promise<AuthUser | null> {
  if (!rawToken) return null;
  const tokenHash = hashSessionToken(rawToken);
  const nowIso = new Date().toISOString();

  const row = await db.queryOne<{
    token_hash: string;
    user_id: string;
    expires_at: string;
    username: string;
    created_at: string;
  }>(
    `SELECT s.token_hash, s.user_id, s.expires_at, u.username, u.created_at
     FROM sessions s
     INNER JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = ?`,
    [tokenHash]
  );

  if (!row) return null;

  if (row.expires_at <= nowIso) {
    await db.execute('DELETE FROM sessions WHERE token_hash = ?', [tokenHash]);
    return null;
  }

  await db.execute('UPDATE sessions SET last_seen_at = ? WHERE token_hash = ?', [nowIso, tokenHash]);

  return {
    id: row.user_id,
    username: row.username,
    created_at: row.created_at,
    remaining_recovery_codes: await countUnusedRecoveryCodes(db, row.user_id),
  };
}

export async function deleteSession(db: DB, rawToken?: string): Promise<void> {
  if (!rawToken) return;
  await db.execute('DELETE FROM sessions WHERE token_hash = ?', [hashSessionToken(rawToken)]);
}

export async function pruneExpiredSessions(db: DB): Promise<number> {
  const res = await db.execute('DELETE FROM sessions WHERE expires_at <= ?', [
    new Date().toISOString(),
  ]);
  return res.affectedRows;
}

/**
 * Registers a new user with scrypt-hashed password, 8 one-time recovery codes,
 * their own currency setting (default NPR), and default categories (empty tracker).
 */
export async function signupUser(
  db: DB,
  params: { username: string; password: string; currency: SupportedCurrency }
): Promise<{ user: AuthUser; token: string; recoveryCodes: string[] }> {
  const cleanUsername = params.username.trim();
  const usernameLower = cleanUsername.toLowerCase();

  const existing = await db.queryOne<{ id: string }>(
    'SELECT id FROM users WHERE username_lower = ?',
    [usernameLower]
  );
  if (existing) {
    throw new AuthError(409, 'Username is already taken');
  }

  const passwordHash = await hashSecret(params.password);
  const recoveryPairs = await generateHashedRecoveryCodes();
  const userId = crypto.randomUUID();
  const now = new Date();
  const createdAt = now.toISOString();

  let token = '';
  try {
    await db.withTransaction(async (tx) => {
      await tx.execute(
        `INSERT INTO users (id, username, username_lower, password_hash, created_at)
         VALUES (?, ?, ?, ?, ?)`,
        [userId, cleanUsername, usernameLower, passwordHash, createdAt]
      );

      await tx.execute(
        `INSERT INTO user_settings (user_id, currency, updated_at)
         VALUES (?, ?, ?)`,
        [userId, params.currency, createdAt]
      );

      for (const pair of recoveryPairs) {
        await tx.execute(
          `INSERT INTO recovery_codes (id, user_id, code_hash, used_at, created_at)
           VALUES (?, ?, ?, NULL, ?)`,
          [crypto.randomUUID(), userId, pair.hash, createdAt]
        );
      }

      // New users get default categories and an empty tracker (no sample accounts/transactions/budgets)
      await seedDefaultCategoriesForUser(tx, userId);

      token = await insertSessionRow(tx, userId, now);
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : '';
    const code = (err as { code?: string })?.code;
    if (code === 'ER_DUP_ENTRY' || msg.includes('UNIQUE') || msg.includes('Duplicate')) {
      throw new AuthError(409, 'Username is already taken');
    }
    throw err;
  }

  const user: AuthUser = {
    id: userId,
    username: cleanUsername,
    created_at: createdAt,
    remaining_recovery_codes: recoveryPairs.length,
  };

  return {
    user,
    token,
    recoveryCodes: recoveryPairs.map((p) => p.plain),
  };
}

export async function loginUser(
  db: DB,
  params: { username: string; password: string }
): Promise<{ user: AuthUser; token: string }> {
  const usernameLower = params.username.trim().toLowerCase();
  const row = await db.queryOne<{
    id: string;
    username: string;
    password_hash: string;
    created_at: string;
  }>('SELECT id, username, password_hash, created_at FROM users WHERE username_lower = ?', [
    usernameLower,
  ]);

  if (!row) {
    await verifySecret(params.password, DUMMY_HASH);
    throw new AuthError(401, 'Invalid username or password');
  }

  const ok = await verifySecret(params.password, row.password_hash);
  if (!ok) {
    throw new AuthError(401, 'Invalid username or password');
  }

  await pruneExpiredSessions(db);
  const token = await insertSessionRow(db, row.id);

  return {
    user: {
      id: row.id,
      username: row.username,
      created_at: row.created_at,
      remaining_recovery_codes: await countUnusedRecoveryCodes(db, row.id),
    },
    token,
  };
}

export async function changeUserPassword(
  db: DB,
  userId: string,
  params: { currentPassword: string; newPassword: string }
): Promise<{ user: AuthUser; token: string }> {
  const row = await db.queryOne<{ id: string; password_hash: string }>(
    'SELECT id, password_hash FROM users WHERE id = ?',
    [userId]
  );
  if (!row) {
    throw new AuthError(404, 'Account not found');
  }

  const valid = await verifySecret(params.currentPassword, row.password_hash);
  if (!valid) {
    throw new AuthError(401, 'Current password is incorrect');
  }

  const nextHash = await hashSecret(params.newPassword);
  let newToken = '';

  await db.withTransaction(async (tx) => {
    await tx.execute('UPDATE users SET password_hash = ? WHERE id = ?', [nextHash, userId]);
    await tx.execute('DELETE FROM sessions WHERE user_id = ?', [userId]);
    newToken = await insertSessionRow(tx, userId);
  });

  const user = await getAuthUserRecord(db, userId);
  if (!user) throw new AuthError(404, 'Account not found');
  return { user, token: newToken };
}

export async function resetPasswordWithRecoveryCode(
  db: DB,
  params: { username: string; recoveryCode: string; newPassword: string }
): Promise<{ user: AuthUser; token: string }> {
  const usernameLower = params.username.trim().toLowerCase();
  const normalizedInput = normalizeRecoveryCode(params.recoveryCode);

  const userRow = await db.queryOne<{ id: string; username: string; created_at: string }>(
    'SELECT id, username, created_at FROM users WHERE username_lower = ?',
    [usernameLower]
  );

  if (!userRow) {
    await verifySecret(normalizedInput, DUMMY_HASH);
    throw new AuthError(401, 'Invalid username or recovery code');
  }

  const unusedCodes = await db.query<{ id: string; code_hash: string }>(
    'SELECT id, code_hash FROM recovery_codes WHERE user_id = ? AND used_at IS NULL',
    [userRow.id]
  );

  let matchedCodeId: string | null = null;
  for (const c of unusedCodes) {
    const match = await verifySecret(normalizedInput, c.code_hash);
    if (match && !matchedCodeId) {
      matchedCodeId = c.id;
    }
  }

  if (!matchedCodeId) {
    throw new AuthError(401, 'Invalid username or recovery code');
  }

  const nextHash = await hashSecret(params.newPassword);
  const now = new Date();
  const nowIso = now.toISOString();
  let token = '';

  await db.withTransaction(async (tx) => {
    const markRes = await tx.execute(
      'UPDATE recovery_codes SET used_at = ? WHERE id = ? AND user_id = ? AND used_at IS NULL',
      [nowIso, matchedCodeId, userRow.id]
    );

    if (markRes.affectedRows !== 1) {
      throw new AuthError(401, 'Recovery code has already been used');
    }

    await tx.execute('UPDATE users SET password_hash = ? WHERE id = ?', [nextHash, userRow.id]);
    await tx.execute('DELETE FROM sessions WHERE user_id = ?', [userRow.id]);
    token = await insertSessionRow(tx, userRow.id, now);
  });

  const user = await getAuthUserRecord(db, userRow.id);
  if (!user) throw new AuthError(404, 'Account not found');
  return { user, token };
}

export async function regenerateRecoveryCodes(
  db: DB,
  userId: string,
  password: string
): Promise<{ recoveryCodes: string[]; remaining_recovery_codes: number }> {
  const row = await db.queryOne<{ id: string; password_hash: string }>(
    'SELECT id, password_hash FROM users WHERE id = ?',
    [userId]
  );
  if (!row) {
    throw new AuthError(404, 'Account not found');
  }

  const valid = await verifySecret(password, row.password_hash);
  if (!valid) {
    throw new AuthError(401, 'Password is incorrect');
  }

  const pairs = await generateHashedRecoveryCodes();
  const createdAt = new Date().toISOString();

  await db.withTransaction(async (tx) => {
    await tx.execute('DELETE FROM recovery_codes WHERE user_id = ?', [userId]);
    for (const pair of pairs) {
      await tx.execute(
        `INSERT INTO recovery_codes (id, user_id, code_hash, used_at, created_at)
         VALUES (?, ?, ?, NULL, ?)`,
        [crypto.randomUUID(), userId, pair.hash, createdAt]
      );
    }
  });

  return {
    recoveryCodes: pairs.map((p) => p.plain),
    remaining_recovery_codes: pairs.length,
  };
}

export async function deleteUserAccount(
  db: DB,
  userId: string,
  password: string
): Promise<void> {
  const row = await db.queryOne<{ id: string; password_hash: string }>(
    'SELECT id, password_hash FROM users WHERE id = ?',
    [userId]
  );
  if (!row) {
    throw new AuthError(404, 'Account not found');
  }

  const valid = await verifySecret(password, row.password_hash);
  if (!valid) {
    throw new AuthError(401, 'Password is incorrect');
  }

  await db.withTransaction(async (tx) => {
    // Strict FK dependency order (transactions references accounts ON DELETE RESTRICT)
    await tx.execute('DELETE FROM transactions WHERE user_id = ?', [userId]);
    await tx.execute('DELETE FROM budgets WHERE user_id = ?', [userId]);
    await tx.execute('DELETE FROM import_batches WHERE user_id = ?', [userId]);
    await tx.execute('DELETE FROM accounts WHERE user_id = ?', [userId]);
    await tx.execute('DELETE FROM categories WHERE user_id = ?', [userId]);
    await tx.execute('DELETE FROM user_settings WHERE user_id = ?', [userId]);
    await tx.execute('DELETE FROM recovery_codes WHERE user_id = ?', [userId]);
    await tx.execute('DELETE FROM sessions WHERE user_id = ?', [userId]);
    await tx.execute('DELETE FROM users WHERE id = ?', [userId]);
  });
}
