import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Request, Response } from 'express';
import type { DB } from '../db/database.js';
import { seedDefaultCategoriesForUser } from '../db/seed.js';
import type {
  ActiveSessionInfo,
  AuthUser,
  SupportedCurrency,
  TotpSetupResponse,
} from '../../shared/types.js';
import { recordAuditLog, type RequestClientMeta } from './audit.js';
import { decryptAtRest, encryptAtRest } from './crypto.js';
import {
  buildOtpauthUri,
  generateQrSvg,
  generateTotpSecret,
  verifyTotpCodeWithStep,
} from './totp.js';

export const SESSION_COOKIE_NAME = 'ledger_session';
export const SESSION_TTL_SECONDS = 14 * 24 * 60 * 60; // 14 days absolute TTL
export const SESSION_IDLE_TTL_SECONDS = 7 * 24 * 60 * 60; // 7 days idle timeout
const TWOFA_CHALLENGE_TTL_MS = 5 * 60 * 1000; // 5 minutes
const MAX_TWOFA_FAILED_ATTEMPTS = 5;
const RECOVERY_CODE_COUNT = 8;
const RECOVERY_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';

const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const SCRYPT_KEYLEN = 64;
const SCRYPT_MAXMEM = 64 * 1024 * 1024;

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
  // Rely exclusively on Express req.secure (only honors X-Forwarded-Proto when TRUST_PROXY is set)
  return Boolean(req.secure);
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
  const row = await db.queryOne<{
    id: string;
    username: string;
    email: string | null;
    created_at: string;
    totp_enabled: number;
  }>('SELECT id, username, email, created_at, totp_enabled FROM users WHERE id = ?', [userId]);
  if (!row) return null;
  return {
    id: row.id,
    username: row.username,
    email: row.email ?? null,
    created_at: row.created_at,
    remaining_recovery_codes: await countUnusedRecoveryCodes(db, row.id),
    totp_enabled: Number(row.totp_enabled) === 1,
  };
}

async function insertSessionRow(
  db: DB,
  userId: string,
  meta?: Partial<RequestClientMeta>,
  now: Date = new Date()
): Promise<string> {
  const rawToken = crypto.randomBytes(32).toString('base64url');
  const tokenHash = hashSessionToken(rawToken);
  const sessionId = crypto.randomUUID();
  const createdAt = now.toISOString();
  const expiresAt = new Date(now.getTime() + SESSION_TTL_SECONDS * 1000).toISOString();

  await db.execute(
    `INSERT INTO sessions (token_hash, id, user_id, ip_address, user_agent, device_label, created_at, expires_at, last_seen_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      tokenHash,
      sessionId,
      userId,
      meta?.ipAddress ?? '',
      meta?.userAgent ?? '',
      meta?.deviceLabel ?? 'Unknown device',
      createdAt,
      expiresAt,
      createdAt,
    ]
  );

  return rawToken;
}

export async function lookupSession(db: DB, rawToken: string): Promise<AuthUser | null> {
  if (!rawToken) return null;
  const tokenHash = hashSessionToken(rawToken);
  const now = new Date();
  const nowIso = now.toISOString();

  const row = await db.queryOne<{
    token_hash: string;
    id: string | null;
    user_id: string;
    expires_at: string;
    last_seen_at: string;
    username: string;
    email: string | null;
    created_at: string;
    totp_enabled: number;
  }>(
    `SELECT s.token_hash, s.id, s.user_id, s.expires_at, s.last_seen_at, u.username, u.email, u.created_at, u.totp_enabled
     FROM sessions s
     INNER JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = ?`,
    [tokenHash]
  );

  if (!row) return null;

  const lastSeenMs = Date.parse(row.last_seen_at);
  const isIdleExpired =
    Number.isFinite(lastSeenMs) && now.getTime() - lastSeenMs > SESSION_IDLE_TTL_SECONDS * 1000;

  if (row.expires_at <= nowIso || isIdleExpired) {
    await db.execute('DELETE FROM sessions WHERE token_hash = ?', [tokenHash]);
    return null;
  }

  // Backfill public session id if upgrading an older session row
  if (!row.id) {
    await db.execute('UPDATE sessions SET id = ?, last_seen_at = ? WHERE token_hash = ?', [
      crypto.randomUUID(),
      nowIso,
      tokenHash,
    ]);
  } else {
    await db.execute('UPDATE sessions SET last_seen_at = ? WHERE token_hash = ?', [
      nowIso,
      tokenHash,
    ]);
  }

  return {
    id: row.user_id,
    username: row.username,
    email: row.email ?? null,
    created_at: row.created_at,
    remaining_recovery_codes: await countUnusedRecoveryCodes(db, row.user_id),
    totp_enabled: Number(row.totp_enabled) === 1,
  };
}

export async function deleteSession(db: DB, rawToken?: string): Promise<string | null> {
  if (!rawToken) return null;
  const hash = hashSessionToken(rawToken);
  const row = await db.queryOne<{ user_id: string }>(
    'SELECT user_id FROM sessions WHERE token_hash = ?',
    [hash]
  );
  await db.execute('DELETE FROM sessions WHERE token_hash = ?', [hash]);
  return row?.user_id ?? null;
}

export async function pruneExpiredSessions(db: DB): Promise<number> {
  const nowIso = new Date().toISOString();
  await db.execute('DELETE FROM twofa_challenges WHERE expires_at <= ?', [nowIso]);
  const res = await db.execute('DELETE FROM sessions WHERE expires_at <= ?', [nowIso]);
  return res.affectedRows;
}

export async function listUserSessions(
  db: DB,
  userId: string,
  currentRawToken?: string
): Promise<ActiveSessionInfo[]> {
  const nowIso = new Date().toISOString();
  const currentHash = currentRawToken ? hashSessionToken(currentRawToken) : '';

  const rows = await db.query<{
    token_hash: string;
    id: string | null;
    device_label: string;
    ip_address: string;
    created_at: string;
    last_seen_at: string;
    expires_at: string;
  }>(
    `SELECT token_hash, id, device_label, ip_address, created_at, last_seen_at, expires_at
     FROM sessions
     WHERE user_id = ? AND expires_at > ?
     ORDER BY last_seen_at DESC`,
    [userId, nowIso]
  );

  const result: ActiveSessionInfo[] = [];
  for (const r of rows) {
    let sessionId = r.id;
    if (!sessionId) {
      sessionId = crypto.randomUUID();
      await db.execute('UPDATE sessions SET id = ? WHERE token_hash = ?', [
        sessionId,
        r.token_hash,
      ]);
    }
    result.push({
      id: sessionId,
      device_label: r.device_label || 'Unknown device',
      ip_address: r.ip_address || 'Unknown',
      created_at: r.created_at,
      last_seen_at: r.last_seen_at,
      expires_at: r.expires_at,
      is_current: r.token_hash === currentHash,
    });
  }
  return result;
}

export async function revokeUserSessionById(
  db: DB,
  userId: string,
  sessionId: string,
  meta?: Partial<RequestClientMeta>
): Promise<boolean> {
  const res = await db.execute('DELETE FROM sessions WHERE id = ? AND user_id = ?', [
    sessionId,
    userId,
  ]);
  if (res.affectedRows > 0) {
    await recordAuditLog(db, {
      userId,
      eventType: 'session_revoked',
      meta,
      detail: `Revoked session ${sessionId.slice(0, 8)}`,
    });
    return true;
  }
  return false;
}

async function consumeRecoveryCode(db: DB, userId: string, rawCode: string): Promise<boolean> {
  const normalizedInput = normalizeRecoveryCode(rawCode);
  const unusedCodes = await db.query<{ id: string; code_hash: string }>(
    'SELECT id, code_hash FROM recovery_codes WHERE user_id = ? AND used_at IS NULL',
    [userId]
  );

  let matchedCodeId: string | null = null;
  for (const c of unusedCodes) {
    const match = await verifySecret(normalizedInput, c.code_hash);
    if (match && !matchedCodeId) {
      matchedCodeId = c.id;
    }
  }
  if (!matchedCodeId) return false;

  const markRes = await db.execute(
    'UPDATE recovery_codes SET used_at = ? WHERE id = ? AND user_id = ? AND used_at IS NULL',
    [new Date().toISOString(), matchedCodeId, userId]
  );
  return markRes.affectedRows === 1;
}

export async function signupUser(
  db: DB,
  params: { username: string; email: string; password: string; currency: SupportedCurrency },
  meta?: Partial<RequestClientMeta>
): Promise<{ user: AuthUser; token: string; recoveryCodes: string[] }> {
  const cleanUsername = params.username.trim();
  const usernameLower = cleanUsername.toLowerCase();
  const cleanEmail = params.email.trim();
  const emailLower = cleanEmail.toLowerCase();

  const existingUsername = await db.queryOne<{ id: string }>(
    'SELECT id FROM users WHERE username_lower = ?',
    [usernameLower]
  );
  if (existingUsername) {
    throw new AuthError(409, 'Username is already taken');
  }

  const existingEmail = await db.queryOne<{ id: string }>(
    'SELECT id FROM users WHERE email_lower = ?',
    [emailLower]
  );
  if (existingEmail) {
    throw new AuthError(409, 'An account with this email already exists');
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
        `INSERT INTO users (id, username, username_lower, email, email_lower, password_hash, totp_secret, totp_pending_secret, totp_enabled, created_at)
         VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, 0, ?)`,
        [userId, cleanUsername, usernameLower, cleanEmail, emailLower, passwordHash, createdAt]
      );

      await tx.execute(
        `INSERT INTO user_settings (user_id, currency, calendar_system, number_format, updated_at)
         VALUES (?, ?, 'ad', 'standard', ?)`,
        [userId, params.currency, createdAt]
      );

      for (const pair of recoveryPairs) {
        await tx.execute(
          `INSERT INTO recovery_codes (id, user_id, code_hash, used_at, created_at)
           VALUES (?, ?, ?, NULL, ?)`,
          [crypto.randomUUID(), userId, pair.hash, createdAt]
        );
      }

      await seedDefaultCategoriesForUser(tx, userId);
      token = await insertSessionRow(tx, userId, meta, now);
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : '';
    const code = (err as { code?: string })?.code;
    if (code === 'ER_DUP_ENTRY' || msg.includes('UNIQUE') || msg.includes('Duplicate')) {
      if (msg.toLowerCase().includes('email')) {
        throw new AuthError(409, 'An account with this email already exists');
      }
      throw new AuthError(409, 'Username is already taken');
    }
    throw err;
  }

  await recordAuditLog(db, {
    userId,
    eventType: 'signup',
    meta,
    detail: `Account created (${params.currency})`,
  });

  const user: AuthUser = {
    id: userId,
    username: cleanUsername,
    email: cleanEmail,
    created_at: createdAt,
    remaining_recovery_codes: recoveryPairs.length,
    totp_enabled: false,
  };

  return {
    user,
    token,
    recoveryCodes: recoveryPairs.map((p) => p.plain),
  };
}

export async function loginUser(
  db: DB,
  params: { identifier: string; password: string },
  meta?: Partial<RequestClientMeta>
): Promise<
  | { requires2fa: false; user: AuthUser; token: string }
  | { requires2fa: true; challengeToken: string }
> {
  const identLower = params.identifier.trim().toLowerCase();
  const byEmail = identLower.includes('@');
  const row = await db.queryOne<{
    id: string;
    username: string;
    email: string | null;
    password_hash: string;
    totp_enabled: number;
    created_at: string;
  }>(
    byEmail
      ? 'SELECT id, username, email, password_hash, totp_enabled, created_at FROM users WHERE email_lower = ?'
      : 'SELECT id, username, email, password_hash, totp_enabled, created_at FROM users WHERE username_lower = ?',
    [identLower]
  );

  if (!row) {
    await verifySecret(params.password, DUMMY_HASH);
    throw new AuthError(401, 'Invalid email/username or password');
  }

  const ok = await verifySecret(params.password, row.password_hash);
  if (!ok) {
    await recordAuditLog(db, {
      userId: row.id,
      eventType: 'login_failed',
      meta,
      detail: 'Incorrect password',
    });
    throw new AuthError(401, 'Invalid email/username or password');
  }

  await pruneExpiredSessions(db);

  if (Number(row.totp_enabled) === 1) {
    const rawChallenge = crypto.randomBytes(32).toString('base64url');
    const now = new Date();
    const expiresAt = new Date(now.getTime() + TWOFA_CHALLENGE_TTL_MS).toISOString();
    await db.execute(
      `INSERT INTO twofa_challenges (token_hash, user_id, expires_at, created_at)
       VALUES (?, ?, ?, ?)`,
      [hashSessionToken(rawChallenge), row.id, expiresAt, now.toISOString()]
    );
    await recordAuditLog(db, {
      userId: row.id,
      eventType: 'login_2fa_required',
      meta,
      detail: 'Password verified; awaiting 2FA code',
    });
    return { requires2fa: true, challengeToken: rawChallenge };
  }

  const token = await insertSessionRow(db, row.id, meta);
  await recordAuditLog(db, {
    userId: row.id,
    eventType: 'login_success',
    meta,
    detail: `Signed in from ${meta?.deviceLabel ?? 'Unknown device'}`,
  });

  return {
    requires2fa: false,
    user: {
      id: row.id,
      username: row.username,
      email: row.email ?? null,
      created_at: row.created_at,
      remaining_recovery_codes: await countUnusedRecoveryCodes(db, row.id),
      totp_enabled: false,
    },
    token,
  };
}

export async function verifyTwoFactorLogin(
  db: DB,
  params: { challenge_token: string; code: string },
  meta?: Partial<RequestClientMeta>
): Promise<{ user: AuthUser; token: string; usedRecoveryCode: boolean }> {
  const challengeHash = hashSessionToken(params.challenge_token);
  const nowIso = new Date().toISOString();

  const ch = await db.queryOne<{
    token_hash: string;
    user_id: string;
    failed_attempts: number;
    expires_at: string;
  }>(
    'SELECT token_hash, user_id, failed_attempts, expires_at FROM twofa_challenges WHERE token_hash = ?',
    [challengeHash]
  );

  if (!ch || ch.expires_at <= nowIso) {
    if (ch) {
      await db.execute('DELETE FROM twofa_challenges WHERE token_hash = ?', [challengeHash]);
    }
    throw new AuthError(401, 'Verification challenge expired. Please sign in again.');
  }

  if (Number(ch.failed_attempts ?? 0) >= MAX_TWOFA_FAILED_ATTEMPTS) {
    await db.execute('DELETE FROM twofa_challenges WHERE token_hash = ?', [challengeHash]);
    throw new AuthError(401, 'Too many invalid verification attempts. Please sign in again.');
  }

  const userRow = await db.queryOne<{
    id: string;
    totp_secret: string | null;
    totp_last_used_step: number | null;
  }>('SELECT id, totp_secret, totp_last_used_step FROM users WHERE id = ?', [ch.user_id]);
  if (!userRow?.totp_secret) {
    throw new AuthError(401, 'Two-factor authentication is not configured');
  }

  const plainSecret = decryptAtRest(userRow.totp_secret);
  const lastStep =
    userRow.totp_last_used_step === null || userRow.totp_last_used_step === undefined
      ? null
      : Number(userRow.totp_last_used_step);

  let usedRecoveryCode = false;
  const totpCheck = verifyTotpCodeWithStep(plainSecret, params.code, Date.now(), lastStep);
  let verified = totpCheck.valid;
  if (!verified) {
    usedRecoveryCode = await consumeRecoveryCode(db, ch.user_id, params.code);
    verified = usedRecoveryCode;
  }

  if (!verified) {
    const nextAttempts = Number(ch.failed_attempts ?? 0) + 1;
    if (nextAttempts >= MAX_TWOFA_FAILED_ATTEMPTS) {
      await db.execute('DELETE FROM twofa_challenges WHERE token_hash = ?', [challengeHash]);
      await recordAuditLog(db, {
        userId: ch.user_id,
        eventType: 'login_2fa_locked',
        meta,
        detail: '2FA challenge invalidated after 5 failed attempts',
      });
      throw new AuthError(401, 'Too many invalid verification attempts. Please sign in again.');
    }

    await db.execute(
      'UPDATE twofa_challenges SET failed_attempts = failed_attempts + 1 WHERE token_hash = ?',
      [challengeHash]
    );
    await recordAuditLog(db, {
      userId: ch.user_id,
      eventType: 'login_2fa_failed',
      meta,
      detail: 'Invalid 2FA or recovery code',
    });
    throw new AuthError(401, 'Invalid verification code');
  }

  let token = '';
  await db.withTransaction(async (tx) => {
    if (!usedRecoveryCode && totpCheck.matchedStep !== null) {
      // Atomic replay guard against concurrent submissions of the same TOTP step
      const stepRes = await tx.execute(
        'UPDATE users SET totp_last_used_step = ? WHERE id = ? AND (totp_last_used_step IS NULL OR totp_last_used_step < ?)',
        [totpCheck.matchedStep, ch.user_id, totpCheck.matchedStep]
      );
      if (stepRes.affectedRows !== 1) {
        throw new AuthError(401, 'Verification code has already been used. Wait for the next code.');
      }
    }

    const delRes = await tx.execute('DELETE FROM twofa_challenges WHERE token_hash = ?', [
      challengeHash,
    ]);
    if (delRes.affectedRows !== 1) {
      throw new AuthError(401, 'Verification challenge expired. Please sign in again.');
    }
    token = await insertSessionRow(tx, ch.user_id, meta);
  });

  await recordAuditLog(db, {
    userId: ch.user_id,
    eventType: 'login_success',
    meta,
    detail: usedRecoveryCode
      ? 'Signed in via recovery code (2FA bypass)'
      : 'Signed in with 2FA authenticator',
  });

  const user = await getAuthUserRecord(db, ch.user_id);
  if (!user) throw new AuthError(404, 'Account not found');
  return { user, token, usedRecoveryCode };
}

export async function startTotpSetup(db: DB, userId: string): Promise<TotpSetupResponse> {
  const row = await db.queryOne<{ username: string }>('SELECT username FROM users WHERE id = ?', [
    userId,
  ]);
  if (!row) throw new AuthError(404, 'Account not found');

  const secret = generateTotpSecret();
  await db.execute('UPDATE users SET totp_pending_secret = ? WHERE id = ?', [
    encryptAtRest(secret),
    userId,
  ]);
  const otpauth_uri = buildOtpauthUri(row.username, secret);
  const qr_svg = await generateQrSvg(otpauth_uri);

  return { secret, otpauth_uri, qr_svg };
}

export async function confirmTotpSetup(
  db: DB,
  userId: string,
  code: string,
  meta?: Partial<RequestClientMeta>
): Promise<{ user: AuthUser; token: string }> {
  const row = await db.queryOne<{ totp_pending_secret: string | null }>(
    'SELECT totp_pending_secret FROM users WHERE id = ?',
    [userId]
  );
  if (!row?.totp_pending_secret) {
    throw new AuthError(400, 'Start 2FA setup first before verifying a code');
  }

  const plainPending = decryptAtRest(row.totp_pending_secret);
  const check = verifyTotpCodeWithStep(plainPending, code);
  if (!check.valid || check.matchedStep === null) {
    throw new AuthError(401, 'Invalid 6-digit code. Check your authenticator clock and retry.');
  }

  let newToken = '';
  await db.withTransaction(async (tx) => {
    await tx.execute(
      'UPDATE users SET totp_secret = ?, totp_pending_secret = NULL, totp_enabled = 1, totp_last_used_step = ? WHERE id = ?',
      [encryptAtRest(plainPending), check.matchedStep, userId]
    );
    // Rotate active session and revoke older pre-2FA sessions
    await tx.execute('DELETE FROM sessions WHERE user_id = ?', [userId]);
    newToken = await insertSessionRow(tx, userId, meta);
  });

  await recordAuditLog(db, {
    userId,
    eventType: 'totp_enabled',
    meta,
    detail: 'Enabled authenticator app 2FA and rotated session',
  });

  const user = await getAuthUserRecord(db, userId);
  if (!user) throw new AuthError(404, 'Account not found');
  return { user, token: newToken };
}

export async function disableTotp(
  db: DB,
  userId: string,
  params: { password: string; code: string },
  meta?: Partial<RequestClientMeta>
): Promise<{ user: AuthUser; token: string }> {
  const row = await db.queryOne<{
    password_hash: string;
    totp_secret: string | null;
    totp_enabled: number;
    totp_last_used_step: number | null;
  }>('SELECT password_hash, totp_secret, totp_enabled, totp_last_used_step FROM users WHERE id = ?', [
    userId,
  ]);

  if (!row) throw new AuthError(404, 'Account not found');
  if (Number(row.totp_enabled) !== 1 || !row.totp_secret) {
    throw new AuthError(400, 'Two-factor authentication is not currently enabled');
  }

  const pwOk = await verifySecret(params.password, row.password_hash);
  if (!pwOk) throw new AuthError(401, 'Password is incorrect');

  const plainSecret = decryptAtRest(row.totp_secret);
  const lastStep =
    row.totp_last_used_step === null || row.totp_last_used_step === undefined
      ? null
      : Number(row.totp_last_used_step);

  const check = verifyTotpCodeWithStep(plainSecret, params.code, Date.now(), lastStep);
  let codeOk = check.valid;
  if (!codeOk) {
    codeOk = await consumeRecoveryCode(db, userId, params.code);
  }
  if (!codeOk) {
    throw new AuthError(401, 'Invalid authenticator or recovery code');
  }

  let newToken = '';
  await db.withTransaction(async (tx) => {
    await tx.execute(
      'UPDATE users SET totp_secret = NULL, totp_pending_secret = NULL, totp_enabled = 0, totp_last_used_step = NULL WHERE id = ?',
      [userId]
    );
    await tx.execute('DELETE FROM sessions WHERE user_id = ?', [userId]);
    newToken = await insertSessionRow(tx, userId, meta);
  });

  await recordAuditLog(db, {
    userId,
    eventType: 'totp_disabled',
    meta,
    detail: 'Disabled authenticator app 2FA and rotated session',
  });

  const user = await getAuthUserRecord(db, userId);
  if (!user) throw new AuthError(404, 'Account not found');
  return { user, token: newToken };
}

export async function changeUserPassword(
  db: DB,
  userId: string,
  params: { currentPassword: string; newPassword: string },
  meta?: Partial<RequestClientMeta>
): Promise<{ user: AuthUser; token: string }> {
  const row = await db.queryOne<{ id: string; password_hash: string }>(
    'SELECT id, password_hash FROM users WHERE id = ?',
    [userId]
  );
  if (!row) throw new AuthError(404, 'Account not found');

  const valid = await verifySecret(params.currentPassword, row.password_hash);
  if (!valid) throw new AuthError(401, 'Current password is incorrect');

  const nextHash = await hashSecret(params.newPassword);
  let newToken = '';

  await db.withTransaction(async (tx) => {
    await tx.execute('UPDATE users SET password_hash = ? WHERE id = ?', [nextHash, userId]);
    await tx.execute('DELETE FROM sessions WHERE user_id = ?', [userId]);
    newToken = await insertSessionRow(tx, userId, meta);
  });

  await recordAuditLog(db, {
    userId,
    eventType: 'password_changed',
    meta,
    detail: 'Password updated and other sessions revoked',
  });

  const user = await getAuthUserRecord(db, userId);
  if (!user) throw new AuthError(404, 'Account not found');
  return { user, token: newToken };
}

export async function addUserEmail(
  db: DB,
  userId: string,
  email: string,
  meta?: Partial<RequestClientMeta>
): Promise<AuthUser> {
  const row = await db.queryOne<{ id: string; email: string | null }>(
    'SELECT id, email FROM users WHERE id = ?',
    [userId]
  );
  if (!row) throw new AuthError(404, 'Account not found');
  if (row.email && row.email.trim() !== '') {
    throw new AuthError(409, 'An email address is already linked to this account');
  }

  const cleanEmail = email.trim();
  const emailLower = cleanEmail.toLowerCase();

  const existing = await db.queryOne<{ id: string }>(
    'SELECT id FROM users WHERE email_lower = ? AND id != ?',
    [emailLower, userId]
  );
  if (existing) {
    throw new AuthError(409, 'An account with this email already exists');
  }

  try {
    const updateRes = await db.execute(
      "UPDATE users SET email = ?, email_lower = ? WHERE id = ? AND (email IS NULL OR email = '')",
      [cleanEmail, emailLower, userId]
    );
    if (updateRes.affectedRows !== 1) {
      throw new AuthError(409, 'An email address is already linked to this account');
    }
  } catch (err) {
    if (err instanceof AuthError) throw err;
    const msg = err instanceof Error ? err.message : '';
    const code = (err as { code?: string })?.code;
    if (code === 'ER_DUP_ENTRY' || msg.includes('UNIQUE') || msg.includes('Duplicate')) {
      throw new AuthError(409, 'An account with this email already exists');
    }
    throw err;
  }

  await recordAuditLog(db, {
    userId,
    eventType: 'email_added',
    meta,
    detail: 'Added account email address',
  });

  const user = await getAuthUserRecord(db, userId);
  if (!user) throw new AuthError(404, 'Account not found');
  return user;
}

export async function resetPasswordWithRecoveryCode(
  db: DB,
  params: { identifier: string; recoveryCode: string; newPassword: string },
  meta?: Partial<RequestClientMeta>
): Promise<{ user: AuthUser; token: string }> {
  const identLower = params.identifier.trim().toLowerCase();
  const byEmail = identLower.includes('@');
  const normalizedInput = normalizeRecoveryCode(params.recoveryCode);

  const userRow = await db.queryOne<{ id: string; username: string; created_at: string }>(
    byEmail
      ? 'SELECT id, username, created_at FROM users WHERE email_lower = ?'
      : 'SELECT id, username, created_at FROM users WHERE username_lower = ?',
    [identLower]
  );

  if (!userRow) {
    await verifySecret(normalizedInput, DUMMY_HASH);
    throw new AuthError(401, 'Invalid email/username or recovery code');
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
    await recordAuditLog(db, {
      userId: userRow.id,
      eventType: 'password_reset_failed',
      meta,
      detail: 'Invalid recovery code submitted',
    });
    throw new AuthError(401, 'Invalid email/username or recovery code');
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
    token = await insertSessionRow(tx, userRow.id, meta, now);
  });

  await recordAuditLog(db, {
    userId: userRow.id,
    eventType: 'password_reset',
    meta,
    detail: 'Password reset using one-time recovery code',
  });

  const user = await getAuthUserRecord(db, userRow.id);
  if (!user) throw new AuthError(404, 'Account not found');
  return { user, token };
}

export async function regenerateRecoveryCodes(
  db: DB,
  userId: string,
  password: string,
  meta?: Partial<RequestClientMeta>
): Promise<{ recoveryCodes: string[]; remaining_recovery_codes: number }> {
  const row = await db.queryOne<{ id: string; password_hash: string }>(
    'SELECT id, password_hash FROM users WHERE id = ?',
    [userId]
  );
  if (!row) throw new AuthError(404, 'Account not found');

  const valid = await verifySecret(password, row.password_hash);
  if (!valid) throw new AuthError(401, 'Password is incorrect');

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

  await recordAuditLog(db, {
    userId,
    eventType: 'recovery_codes_regenerated',
    meta,
    detail: 'Generated 8 fresh one-time recovery codes',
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
  if (!row) throw new AuthError(404, 'Account not found');

  const valid = await verifySecret(password, row.password_hash);
  if (!valid) throw new AuthError(401, 'Password is incorrect');

  await db.withTransaction(async (tx) => {
    await tx.execute('DELETE FROM recurring_occurrences WHERE user_id = ?', [userId]);
    await tx.execute('DELETE FROM recurring_rules WHERE user_id = ?', [userId]);
    await tx.execute('DELETE FROM receipts WHERE user_id = ?', [userId]);
    await tx.execute('DELETE FROM transaction_splits WHERE user_id = ?', [userId]);
    await tx.execute('DELETE FROM categorization_rules WHERE user_id = ?', [userId]);
    await tx.execute('DELETE FROM fx_rates WHERE user_id = ?', [userId]);
    await tx.execute('DELETE FROM savings_goals WHERE user_id = ?', [userId]);
    await tx.execute('DELETE FROM transactions WHERE user_id = ?', [userId]);
    await tx.execute('DELETE FROM budgets WHERE user_id = ?', [userId]);
    await tx.execute('DELETE FROM import_batches WHERE user_id = ?', [userId]);
    await tx.execute('DELETE FROM accounts WHERE user_id = ?', [userId]);
    await tx.execute('DELETE FROM categories WHERE user_id = ?', [userId]);
    await tx.execute('DELETE FROM user_settings WHERE user_id = ?', [userId]);
    await tx.execute('DELETE FROM recovery_codes WHERE user_id = ?', [userId]);
    await tx.execute('DELETE FROM twofa_challenges WHERE user_id = ?', [userId]);
    await tx.execute('DELETE FROM audit_logs WHERE user_id = ?', [userId]);
    await tx.execute('DELETE FROM sessions WHERE user_id = ?', [userId]);
    await tx.execute('DELETE FROM users WHERE id = ?', [userId]);
  });

  // Clean up all receipt files on disk for this deleted user
  const userUploadDir = path.resolve(process.cwd(), 'uploads', userId);
  try {
    if (fs.existsSync(userUploadDir)) {
      fs.rmSync(userUploadDir, { recursive: true, force: true });
    }
  } catch {
    // Ignore cleanup errors on disk
  }
}
