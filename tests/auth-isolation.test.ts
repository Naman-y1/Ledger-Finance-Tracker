import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import crypto from 'node:crypto';
import { createApp } from '../server/app.js';
import { claimLegacyDataForUsername } from '../server/scripts/claimLegacyData.js';
import { exportFullDatabaseSnapshot } from '../server/scripts/backupDb.js';
import { restoreFullDatabaseSnapshot } from '../server/scripts/restoreDb.js';
import { createTestDb, type TestDbHandle } from './helpers/createTestDb.js';

let handle: TestDbHandle;
let server: Server;
let baseUrl: string;

function getCookiePair(res: Response): string {
  const header = res.headers.get('set-cookie') ?? '';
  return header.split(';')[0] ?? '';
}

async function reqJson<T>(
  path: string,
  opts?: { method?: string; body?: unknown; cookie?: string }
): Promise<{ status: number; data: T; headers: Headers; cookie: string }> {
  const res = await fetch(`${baseUrl}${path}`, {
    method: opts?.method ?? 'GET',
    headers: {
      'Content-Type': 'application/json',
      ...(opts?.cookie ? { Cookie: opts.cookie } : {}),
    },
    body: opts?.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  const text = await res.text();
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  return {
    status: res.status,
    data: data as T,
    headers: res.headers,
    cookie: getCookiePair(res),
  };
}

beforeAll(async () => {
  handle = await createTestDb();
  const app = createApp(handle.db, {
    rateLimits: {
      signup: { windowMs: 60_000, maxRequests: 50 },
      login: { windowMs: 60_000, maxRequests: 50 },
      resetPassword: { windowMs: 60_000, maxRequests: 50 },
    },
  });

  await new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address() as AddressInfo;
      baseUrl = `http://127.0.0.1:${addr.port}`;
      resolve();
    });
  });
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await handle.cleanup();
});

describe('Phase 1: Multi-user Auth, Security & Data Isolation', () => {
  it('blocks unauthenticated access to all private endpoints and exposes no DB backup endpoints', async () => {
    const protectedEndpoints = [
      '/api/accounts',
      '/api/categories',
      '/api/transactions',
      '/api/budgets',
      '/api/dashboard',
      '/api/reports',
      '/api/imports/batches',
      '/api/settings',
      '/api/settings/export',
    ];

    for (const ep of protectedEndpoints) {
      const res = await reqJson(ep);
      expect(res.status).toBe(401);
      expect(res.headers.get('cache-control')).toContain('no-store');
    }

    // Full DB backup/restore must NEVER be exposed over HTTP
    const backupRes = await reqJson('/api/backup');
    expect(backupRes.status).toBe(404);
    const restoreRes = await reqJson('/api/restore', { method: 'POST', body: {} });
    expect(restoreRes.status).toBe(404);
  });

  it('signs up with scrypt hash, httpOnly SameSite=Strict session cookie, 8 recovery codes, default categories, and empty tracker', async () => {
    const signup = await reqJson<{
      user: { id: string; username: string; email: string | null; remaining_recovery_codes: number };
      recoveryCodes: string[];
    }>('/api/auth/signup', {
      method: 'POST',
      body: { username: 'alice', email: 'alice@example.com', password: 'AlicePassword123!' },
    });

    expect(signup.status).toBe(201);
    expect(signup.data.user.username).toBe('alice');
    expect(signup.data.user.email).toBe('alice@example.com');
    expect(signup.data.user.remaining_recovery_codes).toBe(8);
    expect(signup.data.recoveryCodes).toHaveLength(8);

    const setCookie = signup.headers.get('set-cookie') ?? '';
    expect(setCookie).toContain('ledger_session=');
    expect(setCookie).toContain('HttpOnly');
    expect(setCookie).toContain('SameSite=Strict');

    // Verify password is stored with scrypt, not plaintext
    const dbUser = await handle.db.queryOne<{ password_hash: string }>(
      'SELECT password_hash FROM users WHERE id = ?',
      [signup.data.user.id]
    );
    expect(dbUser?.password_hash.startsWith('scrypt$')).toBe(true);
    expect(dbUser?.password_hash).not.toContain('AlicePassword123!');

    // Verify raw session token is NOT stored in plaintext in sessions table
    const rawToken = decodeURIComponent(signup.cookie.replace('ledger_session=', ''));
    const plaintextSession = await handle.db.queryOne(
      'SELECT token_hash FROM sessions WHERE token_hash = ?',
      [rawToken]
    );
    expect(plaintextSession).toBeUndefined();

    // New user gets 10 default categories, NPR setting, and EMPTY tracker (no sample accounts/tx/budgets)
    const cats = await reqJson<{ items: unknown[] }>('/api/categories', { cookie: signup.cookie });
    expect(cats.data.items).toHaveLength(10);

    const accs = await reqJson<{ items: unknown[] }>('/api/accounts', { cookie: signup.cookie });
    expect(accs.data.items).toHaveLength(0);

    const txs = await reqJson<{ items: unknown[]; total: number }>('/api/transactions', {
      cookie: signup.cookie,
    });
    expect(txs.data.total).toBe(0);

    const settings = await reqJson<{ currency: string }>('/api/settings', {
      cookie: signup.cookie,
    });
    expect(settings.data.currency).toBe('NPR');

    // Logout deletes session and invalidates cookie immediately
    const logoutRes = await reqJson<{ loggedOut: boolean }>('/api/auth/logout', {
      method: 'POST',
      cookie: signup.cookie,
    });
    expect(logoutRes.status).toBe(200);
    expect(logoutRes.headers.get('set-cookie')).toContain('Max-Age=0');

    const afterLogout = await reqJson('/api/accounts', { cookie: signup.cookie });
    expect(afterLogout.status).toBe(401);
  });

  it('supports login, change password (revoking prior sessions), and single-use recovery code password reset', async () => {
    const signup = await reqJson<{
      user: { id: string };
      recoveryCodes: string[];
    }>('/api/auth/signup', {
      method: 'POST',
      body: {
        username: 'recovery_user',
        email: 'recovery_user@example.com',
        password: 'InitialPassword1!',
      },
    });
    expect(signup.status).toBe(201);
    const firstSession = signup.cookie;
    const oneTimeCode = signup.data.recoveryCodes[0];

    // Second login creates a second session
    const secondLogin = await reqJson<{ user: { id: string } }>('/api/auth/login', {
      method: 'POST',
      body: {
        username: 'recovery_user',
        email: 'recovery_user@example.com',
        password: 'InitialPassword1!',
      },
    });
    expect(secondLogin.status).toBe(200);
    const secondSession = secondLogin.cookie;

    // Change password rotates session and revokes the first session
    const changed = await reqJson<{ user: { id: string } }>('/api/auth/change-password', {
      method: 'POST',
      cookie: secondSession,
      body: { currentPassword: 'InitialPassword1!', newPassword: 'RotatedPassword2!' },
    });
    expect(changed.status).toBe(200);
    const rotatedSession = changed.cookie;

    expect((await reqJson('/api/auth/me', { cookie: firstSession })).status).toBe(401);
    expect((await reqJson('/api/auth/me', { cookie: rotatedSession })).status).toBe(200);

    // Old password rejected
    const badLogin = await reqJson('/api/auth/login', {
      method: 'POST',
      body: {
        username: 'recovery_user',
        email: 'recovery_user@example.com',
        password: 'InitialPassword1!',
      },
    });
    expect(badLogin.status).toBe(401);

    // Reset password using one-time recovery code
    const reset = await reqJson<{
      user: { id: string };
      remaining_recovery_codes: number;
    }>('/api/auth/reset-password', {
      method: 'POST',
      body: {
        username: 'recovery_user',
        recoveryCode: oneTimeCode,
        newPassword: 'RecoveredPassword3!',
      },
    });
    expect(reset.status).toBe(200);
    expect(reset.data.remaining_recovery_codes).toBe(7);

    // Prior session revoked after password reset
    expect((await reqJson('/api/auth/me', { cookie: rotatedSession })).status).toBe(401);

    // Reusing the SAME one-time recovery code MUST fail
    const replay = await reqJson('/api/auth/reset-password', {
      method: 'POST',
      body: {
        username: 'recovery_user',
        recoveryCode: oneTimeCode,
        newPassword: 'HackedPassword4!',
      },
    });
    expect(replay.status).toBe(401);

    // Logging in with the recovered password succeeds
    const loginRecovered = await reqJson('/api/auth/login', {
      method: 'POST',
      body: { username: 'recovery_user', password: 'RecoveredPassword3!' },
    });
    expect(loginRecovered.status).toBe(200);
  });

  it('strictly prevents User A from viewing, modifying, referencing, exporting, or deleting User B data', async () => {
    const signupA = await reqJson<{ user: { id: string } }>('/api/auth/signup', {
      method: 'POST',
      body: {
        username: 'user_alpha',
        email: 'user_alpha@example.com',
        password: 'AlphaPassword1!',
        currency: 'NPR',
      },
    });
    const signupB = await reqJson<{ user: { id: string } }>('/api/auth/signup', {
      method: 'POST',
      body: {
        username: 'user_beta',
        email: 'user_beta@example.com',
        password: 'BetaPassword1!',
        currency: 'USD',
      },
    });
    const cookieA = signupA.cookie;
    const cookieB = signupB.cookie;
    const userBId = signupB.data.user.id;

    // User A creates their own account
    const accA = await reqJson<{ id: string }>('/api/accounts', {
      method: 'POST',
      cookie: cookieA,
      body: {
        name: 'Alpha Checking',
        type: 'bank',
        currency: 'NPR',
        initial_balance_minor: 100000,
        // Malicious spoofed user_id in request body must be ignored!
        user_id: userBId,
      },
    });
    expect(accA.status).toBe(201);

    // User B creates 2 accounts, a category, a transaction, a budget, and an import batch
    const accB1 = await reqJson<{ id: string }>('/api/accounts', {
      method: 'POST',
      cookie: cookieB,
      body: { name: 'Beta Secret Bank', type: 'bank', currency: 'USD', initial_balance_minor: 999900 },
    });
    const accB2 = await reqJson<{ id: string }>('/api/accounts', {
      method: 'POST',
      cookie: cookieB,
      body: { name: 'Beta Savings', type: 'savings', currency: 'USD', initial_balance_minor: 500000 },
    });
    const catsB = await reqJson<{ items: Array<{ id: string; name: string; type: string }> }>(
      '/api/categories',
      { cookie: cookieB }
    );
    const catBGroceries = catsB.data.items.find((c) => c.name === 'Groceries')!.id;

    const catsA = await reqJson<{ items: Array<{ id: string; name: string; type: string }> }>(
      '/api/categories',
      { cookie: cookieA }
    );
    const catAGroceries = catsA.data.items.find((c) => c.name === 'Groceries')!.id;

    const txB = await reqJson<{ transaction: { id: string } }>('/api/transactions', {
      method: 'POST',
      cookie: cookieB,
      body: {
        type: 'expense',
        account_id: accB1.data.id,
        category_id: catBGroceries,
        amount_minor: 45000,
        date: '2026-12-20',
        merchant: 'Beta Private Merchant',
        note: 'Top secret note',
      },
    });
    expect(txB.status).toBe(201);

    const budgetB = await reqJson<{ items: Array<{ budget_id: string | null; category_id: string }> }>(
      '/api/budgets',
      {
        method: 'PUT',
        cookie: cookieB,
        body: {
          category_id: catBGroceries,
          month: '2026-12',
          limit_minor: 80000,
          rollover_enabled: false,
        },
      }
    );
    const budgetBId = budgetB.data.items.find((b) => b.category_id === catBGroceries)!.budget_id!;

    const importB = await reqJson<{ batch: { id: string } }>('/api/imports/commit', {
      method: 'POST',
      cookie: cookieB,
      body: {
        account_id: accB1.data.id,
        filename: 'beta-secret.csv',
        rows: [
          {
            date: '2026-12-21',
            merchant: 'Beta Imported Vendor',
            note: '',
            type: 'expense',
            is_refund: false,
            amount_minor: 12000,
            category_id: catBGroceries,
          },
        ],
        skipped_count: 0,
        error_count: 0,
      },
    });
    expect(importB.status).toBe(201);

    // 1. User A cannot READ any of User B's resources
    const aAccounts = await reqJson<{ items: Array<{ id: string; name: string }> }>('/api/accounts', {
      cookie: cookieA,
    });
    expect(aAccounts.data.items.map((a) => a.id)).toEqual([accA.data.id]);

    const aTxs = await reqJson<{ items: unknown[]; total: number }>(
      `/api/transactions?accountId=${accB1.data.id}`,
      { cookie: cookieA }
    );
    expect(aTxs.data.total).toBe(0);

    const aDash = await reqJson<{ kpis: { monthly_expense_minor: number; total_net_balance_minor: number } }>(
      '/api/dashboard?month=2026-12',
      { cookie: cookieA }
    );
    expect(aDash.data.kpis.monthly_expense_minor).toBe(0);
    expect(aDash.data.kpis.total_net_balance_minor).toBe(100000);

    const aReports = await reqJson<{ top_merchants: unknown[] }>('/api/reports?month=2026-12', {
      cookie: cookieA,
    });
    expect(aReports.data.top_merchants).toHaveLength(0);

    const aBatches = await reqJson<{ items: unknown[] }>('/api/imports/batches', {
      cookie: cookieA,
    });
    expect(aBatches.data.items).toHaveLength(0);

    // 2. User A's export ONLY contains User A's data (zero Beta records)
    const aExport = await reqJson<{
      user: { username: string };
      accounts: Array<{ id: string }>;
      transactions: unknown[];
    }>('/api/settings/export', { cookie: cookieA });
    expect(aExport.status).toBe(200);
    expect(aExport.data.user.username).toBe('user_alpha');
    expect(aExport.data.accounts.map((a) => a.id)).toEqual([accA.data.id]);
    expect(aExport.data.transactions).toHaveLength(0);
    expect(JSON.stringify(aExport.data)).not.toContain('Beta');

    // 3. User A cannot EDIT or DELETE User B's accounts, categories, transactions, budgets, or import batches
    expect(
      (
        await reqJson(`/api/accounts/${accB1.data.id}`, {
          method: 'PATCH',
          cookie: cookieA,
          body: { name: 'Hacked' },
        })
      ).status
    ).toBe(404);

    expect(
      (
        await reqJson(`/api/categories/${catBGroceries}`, {
          method: 'PATCH',
          cookie: cookieA,
          body: { name: 'Hacked' },
        })
      ).status
    ).toBe(404);

    expect(
      (
        await reqJson(`/api/categories/${catBGroceries}?mode=uncategorize`, {
          method: 'DELETE',
          cookie: cookieA,
        })
      ).status
    ).toBe(404);

    // Cannot reassign User A's own category into User B's category
    expect(
      (
        await reqJson(`/api/categories/${catAGroceries}?mode=reassign&targetCategoryId=${catBGroceries}`, {
          method: 'DELETE',
          cookie: cookieA,
        })
      ).status
    ).toBe(404);

    expect(
      (
        await reqJson(`/api/transactions/${txB.data.transaction.id}`, {
          method: 'PATCH',
          cookie: cookieA,
          body: { merchant: 'Hacked' },
        })
      ).status
    ).toBe(404);

    expect(
      (
        await reqJson(`/api/transactions/${txB.data.transaction.id}`, {
          method: 'DELETE',
          cookie: cookieA,
        })
      ).status
    ).toBe(404);

    expect(
      (
        await reqJson(`/api/budgets/${budgetBId}`, {
          method: 'DELETE',
          cookie: cookieA,
        })
      ).status
    ).toBe(404);

    expect(
      (
        await reqJson(`/api/imports/batches/${importB.data.batch.id}`, {
          method: 'DELETE',
          cookie: cookieA,
        })
      ).status
    ).toBe(404);

    // 4. User A cannot REFERENCE User B's account_id, to_account_id, or category_id when creating/editing/importing
    expect(
      (
        await reqJson('/api/transactions', {
          method: 'POST',
          cookie: cookieA,
          body: {
            type: 'expense',
            account_id: accB1.data.id,
            category_id: catAGroceries,
            amount_minor: 500,
            date: '2026-12-22',
            merchant: 'Cross account attempt',
            note: '',
          },
        })
      ).status
    ).toBe(404);

    expect(
      (
        await reqJson('/api/transactions', {
          method: 'POST',
          cookie: cookieA,
          body: {
            type: 'expense',
            account_id: accA.data.id,
            category_id: catBGroceries,
            amount_minor: 500,
            date: '2026-12-22',
            merchant: 'Cross category attempt',
            note: '',
          },
        })
      ).status
    ).toBe(404);

    expect(
      (
        await reqJson('/api/transactions', {
          method: 'POST',
          cookie: cookieA,
          body: {
            type: 'transfer',
            account_id: accA.data.id,
            to_account_id: accB2.data.id,
            amount_minor: 500,
            date: '2026-12-22',
            merchant: 'Cross transfer attempt',
            note: '',
          },
        })
      ).status
    ).toBe(404);

    expect(
      (
        await reqJson('/api/budgets', {
          method: 'PUT',
          cookie: cookieA,
          body: {
            category_id: catBGroceries,
            month: '2026-12',
            limit_minor: 50000,
            rollover_enabled: false,
          },
        })
      ).status
    ).toBe(404);

    expect(
      (
        await reqJson('/api/imports/preview', {
          method: 'POST',
          cookie: cookieA,
          body: {
            account_id: accB1.data.id,
            headers: ['Date', 'Description', 'Amount'],
            rows: [['2026-12-20', 'Beta Private Merchant', '-450.00']],
            mapping: {
              dateColumn: 'Date',
              merchantColumn: 'Description',
              amountMode: 'single',
              amountColumn: 'Amount',
              dateFormat: 'auto',
              signConvention: 'negative_expense',
            },
          },
        })
      ).status
    ).toBe(404);

    expect(
      (
        await reqJson('/api/imports/commit', {
          method: 'POST',
          cookie: cookieA,
          body: {
            account_id: accA.data.id,
            filename: 'bad-cat.csv',
            rows: [
              {
                date: '2026-12-22',
                merchant: 'Test',
                note: '',
                type: 'expense',
                is_refund: false,
                amount_minor: 1000,
                category_id: catBGroceries,
              },
            ],
            skipped_count: 0,
            error_count: 0,
          },
        })
      ).status
    ).toBe(400);

    // 5. User A changing currency does NOT affect User B's settings or accounts
    await reqJson('/api/settings', {
      method: 'PATCH',
      cookie: cookieA,
      body: { currency: 'EUR', applyToAccounts: true },
    });
    const bSettings = await reqJson<{ currency: string }>('/api/settings', { cookie: cookieB });
    expect(bSettings.data.currency).toBe('USD');

    // 6. Deleting User B removes ALL User B rows while leaving User A intact
    const badDelete = await reqJson('/api/auth/account', {
      method: 'DELETE',
      cookie: cookieB,
      body: { password: 'WrongPassword!' },
    });
    expect(badDelete.status).toBe(401);

    const okDelete = await reqJson('/api/auth/account', {
      method: 'DELETE',
      cookie: cookieB,
      body: { password: 'BetaPassword1!' },
    });
    expect(okDelete.status).toBe(200);

    // User B cookie is now dead and User A still has their account untouched
    expect((await reqJson('/api/auth/me', { cookie: cookieB })).status).toBe(401);
    const aStillThere = await reqJson<{ items: Array<{ id: string }> }>('/api/accounts', {
      cookie: cookieA,
    });
    expect(aStillThere.data.items.map((a) => a.id)).toEqual([accA.data.id]);
  });

  it('rate-limits excessive login and signup attempts with HTTP 429', async () => {
    // Dedicated app instance with tight limits for deterministic rate-limit testing
    const tightApp = createApp(handle.db, {
      rateLimits: {
        signup: { windowMs: 60_000, maxRequests: 2 },
        login: { windowMs: 60_000, maxRequests: 3 },
        resetPassword: { windowMs: 60_000, maxRequests: 2 },
      },
    });

    const tightServer = await new Promise<Server>((resolve) => {
      const s = tightApp.listen(0, '127.0.0.1', () => resolve(s));
    });
    const port = (tightServer.address() as AddressInfo).port;
    const url = `http://127.0.0.1:${port}`;

    try {
      for (let i = 0; i < 3; i++) {
        const r = await fetch(`${url}/api/auth/login`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username: 'nobody', password: 'wrongpassword' }),
        });
        expect(r.status).toBe(401);
      }

      const blockedLogin = await fetch(`${url}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'nobody', password: 'wrongpassword' }),
      });
      expect(blockedLogin.status).toBe(429);
      expect(blockedLogin.headers.get('retry-after')).toBeTruthy();

      for (let i = 0; i < 2; i++) {
        await fetch(`${url}/api/auth/signup`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            username: `rl_user_${i}`,
            email: `rl_user_${i}@example.com`,
            password: 'Password123!',
          }),
        });
      }
      const blockedSignup = await fetch(`${url}/api/auth/signup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username: 'rl_user_3',
          email: 'rl_user_3@example.com',
          password: 'Password123!',
        }),
      });
      expect(blockedSignup.status).toBe(429);
    } finally {
      await new Promise<void>((resolve) => tightServer.close(() => resolve()));
    }
  });

  it('keeps legacy unclaimed data hidden from first signup until claimed via local script, and round-trips server backup/restore', async () => {
    // Stage legacy unclaimed rows (`user_id = NULL`)
    const legacyAccId = crypto.randomUUID();
    const legacyCatId = crypto.randomUUID();
    const legacyTxId = crypto.randomUUID();
    const nowIso = new Date().toISOString();

    await handle.db.execute(
      `INSERT INTO accounts (id, user_id, name, type, currency, initial_balance_minor, is_archived, created_at)
       VALUES (?, NULL, 'Legacy Owner Bank', 'bank', 'NPR', 777000, 0, ?)`,
      [legacyAccId, nowIso]
    );
    await handle.db.execute(
      `INSERT INTO categories (id, user_id, name, type, color, icon)
       VALUES (?, NULL, 'Groceries', 'expense', '#2563eb', 'shopping-cart')`,
      [legacyCatId]
    );
    await handle.db.execute(
      `INSERT INTO transactions (
        id, user_id, account_id, category_id, type, amount_minor, date, merchant, note,
        transfer_group_id, transfer_direction, is_refund, import_batch_id, created_at
      ) VALUES (?, NULL, ?, ?, 'expense', 15000, '2026-12-10', 'Legacy Store', '', NULL, NULL, 0, NULL, ?)`,
      [legacyTxId, legacyAccId, legacyCatId, nowIso]
    );

    // First stranger signs up — MUST NOT receive legacy data!
    const stranger = await reqJson('/api/auth/signup', {
      method: 'POST',
      body: {
        username: 'first_stranger',
        email: 'first_stranger@example.com',
        password: 'StrangerPassword1!',
      },
    });
    expect(stranger.status).toBe(201);
    const strangerAccs = await reqJson<{ items: unknown[] }>('/api/accounts', {
      cookie: stranger.cookie,
    });
    expect(strangerAccs.data.items).toHaveLength(0);

    // Real owner signs up, then runs the one-time local claim script
    const owner = await reqJson('/api/auth/signup', {
      method: 'POST',
      body: {
        username: 'real_owner',
        email: 'real_owner@example.com',
        password: 'OwnerPassword1!',
      },
    });
    expect(owner.status).toBe(201);

    const claimSummary = await claimLegacyDataForUsername(handle.db, 'real_owner');
    expect(claimSummary.accounts).toBe(1);
    expect(claimSummary.categories).toBe(1);
    expect(claimSummary.transactions).toBe(1);
    expect(claimSummary.removedUnusedDefaultCategories).toBe(1);

    const ownerAccs = await reqJson<{ items: Array<{ id: string; live_balance_minor: number }> }>(
      '/api/accounts',
      { cookie: owner.cookie }
    );
    expect(ownerAccs.data.items).toHaveLength(1);
    expect(ownerAccs.data.items[0].id).toBe(legacyAccId);
    expect(ownerAccs.data.items[0].live_balance_minor).toBe(777000 - 15000);

    // Stranger STILL sees 0 accounts
    const strangerStillEmpty = await reqJson<{ items: unknown[] }>('/api/accounts', {
      cookie: stranger.cookie,
    });
    expect(strangerStillEmpty.data.items).toHaveLength(0);

    // Server-side full DB backup & restore snapshot round-trip
    const snapshot = await exportFullDatabaseSnapshot(handle.db);
    expect(snapshot.format).toBe('ledger-mysql-backup-v1');
    expect(snapshot.tables.users.length).toBeGreaterThanOrEqual(2);
    expect(snapshot.tables.accounts.some((a) => a.id === legacyAccId)).toBe(true);

    // Wipe and restore into a fresh test DB handle
    const restoreTarget = await createTestDb();
    try {
      const counts = await restoreFullDatabaseSnapshot(restoreTarget.db, snapshot);
      expect(counts.users).toBe(snapshot.tables.users.length);
      expect(counts.accounts).toBe(snapshot.tables.accounts.length);
      expect(counts.transactions).toBe(snapshot.tables.transactions.length);
    } finally {
      await restoreTarget.cleanup();
    }
  });

  it('requires unique email on signup and supports login/reset/rate-limiting by either email or username (plus legacy NULL email users)', async () => {
    // 1. Missing or invalid email rejected with 400
    expect(
      (
        await reqJson('/api/auth/signup', {
          method: 'POST',
          body: { username: 'no_email_user', password: 'StrongPassword1!' },
        })
      ).status
    ).toBe(400);
    expect(
      (
        await reqJson('/api/auth/signup', {
          method: 'POST',
          body: { username: 'bad_email_user', email: 'not-an-email', password: 'StrongPassword1!' },
        })
      ).status
    ).toBe(400);

    // 2. Valid signup stores email & returns it on /me
    const signup = await reqJson<{
      user: { id: string; username: string; email: string | null };
      recoveryCodes: string[];
    }>('/api/auth/signup', {
      method: 'POST',
      body: {
        username: 'dual_login_user',
        email: 'DualUser@Example.COM',
        password: 'StrongPassword1!',
      },
    });
    expect(signup.status).toBe(201);
    expect(signup.data.user.email).toBe('DualUser@Example.COM');

    // Duplicate email (case-insensitive) rejected with 409
    const dupEmail = await reqJson('/api/auth/signup', {
      method: 'POST',
      body: {
        username: 'another_user',
        email: 'dualuser@example.com',
        password: 'StrongPassword1!',
      },
    });
    expect(dupEmail.status).toBe(409);

    // 3. Login works with username OR email (mixed case) via identifier or legacy username field
    const byUsername = await reqJson<{ user: { id: string; email: string | null } }>(
      '/api/auth/login',
      {
        method: 'POST',
        body: { identifier: 'dual_login_user', password: 'StrongPassword1!' },
      }
    );
    expect(byUsername.status).toBe(200);
    expect(byUsername.data.user.id).toBe(signup.data.user.id);

    const byEmail = await reqJson<{ user: { id: string; email: string | null } }>(
      '/api/auth/login',
      {
        method: 'POST',
        body: { identifier: 'DUALUSER@example.com', password: 'StrongPassword1!' },
      }
    );
    expect(byEmail.status).toBe(200);
    expect(byEmail.data.user.id).toBe(signup.data.user.id);
    expect(byEmail.data.user.email).toBe('DualUser@Example.COM');

    const byLegacyUsernameField = await reqJson<{ user: { id: string } }>('/api/auth/login', {
      method: 'POST',
      body: { username: 'dual_login_user', password: 'StrongPassword1!' },
    });
    expect(byLegacyUsernameField.status).toBe(200);

    // Wrong password or unknown email fails with 401
    expect(
      (
        await reqJson('/api/auth/login', {
          method: 'POST',
          body: { identifier: 'dualuser@example.com', password: 'WrongPassword!' },
        })
      ).status
    ).toBe(401);
    expect(
      (
        await reqJson('/api/auth/login', {
          method: 'POST',
          body: { identifier: 'missing@example.com', password: 'StrongPassword1!' },
        })
      ).status
    ).toBe(401);

    // 4. Recovery code password reset works using email
    const resetByEmail = await reqJson<{ user: { id: string }; remaining_recovery_codes: number }>(
      '/api/auth/reset-password',
      {
        method: 'POST',
        body: {
          identifier: 'dualuser@example.com',
          recoveryCode: signup.data.recoveryCodes[0],
          newPassword: 'BrandNewPassword2!',
        },
      }
    );
    expect(resetByEmail.status).toBe(200);
    expect(resetByEmail.data.user.id).toBe(signup.data.user.id);
    expect(resetByEmail.data.remaining_recovery_codes).toBe(7);

    // 5. Legacy user with email = NULL can still log in with username
    await handle.db.execute(
      'UPDATE users SET email = NULL, email_lower = NULL WHERE id = ?',
      [signup.data.user.id]
    );
    const legacyLogin = await reqJson<{ user: { id: string; email: string | null } }>(
      '/api/auth/login',
      {
        method: 'POST',
        body: { identifier: 'dual_login_user', password: 'BrandNewPassword2!' },
      }
    );
    expect(legacyLogin.status).toBe(200);
    expect(legacyLogin.data.user.email).toBeNull();

    // 6. Rate limiter still enforces per-account throttling when using { identifier: email }
    const tightEmailApp = createApp(handle.db, {
      rateLimits: {
        login: { windowMs: 60_000, maxRequests: 2 },
      },
    });
    const tightEmailServer = await new Promise<Server>((resolve) => {
      const s = tightEmailApp.listen(0, '127.0.0.1', () => resolve(s));
    });
    const emailPort = (tightEmailServer.address() as AddressInfo).port;
    try {
      for (let i = 0; i < 2; i++) {
        const res = await fetch(`http://127.0.0.1:${emailPort}/api/auth/login`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ identifier: 'ThrottleMe@Example.com', password: 'bad' }),
        });
        expect(res.status).toBe(401);
      }
      const blocked = await fetch(`http://127.0.0.1:${emailPort}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier: 'throttleme@example.com', password: 'bad' }),
      });
      expect(blocked.status).toBe(429);
    } finally {
      await new Promise<void>((resolve) => tightEmailServer.close(() => resolve()));
    }
  });

  it('allows adding an email after sign-in only when the user does not have one yet', async () => {
    // 1. Unauthenticated request rejected
    expect(
      (
        await reqJson('/api/auth/email', {
          method: 'POST',
          body: { email: 'anon@example.com' },
        })
      ).status
    ).toBe(401);

    // 2. User A signs up with an existing email
    const existing = await reqJson<{ user: { id: string; email: string | null } }>(
      '/api/auth/signup',
      {
        method: 'POST',
        body: {
          username: 'email_taken_owner',
          email: 'taken@example.com',
          password: 'StrongPassword1!',
        },
      }
    );
    expect(existing.status).toBe(201);

    // 3. Legacy User B has email = NULL
    const legacySignup = await reqJson<{ user: { id: string; email: string | null } }>(
      '/api/auth/signup',
      {
        method: 'POST',
        body: {
          username: 'legacy_no_email',
          email: 'temp_legacy@example.com',
          password: 'StrongPassword1!',
        },
      }
    );
    expect(legacySignup.status).toBe(201);
    const legacyCookie = legacySignup.cookie;
    await handle.db.execute('UPDATE users SET email = NULL, email_lower = NULL WHERE id = ?', [
      legacySignup.data.user.id,
    ]);

    // Invalid email rejected with 400
    expect(
      (
        await reqJson('/api/auth/email', {
          method: 'POST',
          cookie: legacyCookie,
          body: { email: 'not-valid' },
        })
      ).status
    ).toBe(400);

    // Duplicate email (case-insensitive) rejected with 409
    expect(
      (
        await reqJson('/api/auth/email', {
          method: 'POST',
          cookie: legacyCookie,
          body: { email: 'TAKEN@example.com' },
        })
      ).status
    ).toBe(409);

    // Adding a valid unused email succeeds and persists on /me
    const added = await reqJson<{ user: { id: string; email: string | null } }>('/api/auth/email', {
      method: 'POST',
      cookie: legacyCookie,
      body: { email: 'LegacyAdded@Example.com' },
    });
    expect(added.status).toBe(200);
    expect(added.data.user.email).toBe('LegacyAdded@Example.com');

    const me = await reqJson<{ user: { email: string | null } }>('/api/auth/me', {
      cookie: legacyCookie,
    });
    expect(me.status).toBe(200);
    expect(me.data.user.email).toBe('LegacyAdded@Example.com');

    // Can now log in using the newly added email
    const loginWithAdded = await reqJson<{ user: { id: string; email: string | null } }>(
      '/api/auth/login',
      {
        method: 'POST',
        body: { identifier: 'legacyadded@example.com', password: 'StrongPassword1!' },
      }
    );
    expect(loginWithAdded.status).toBe(200);
    expect(loginWithAdded.data.user.id).toBe(legacySignup.data.user.id);

    // Audit log records email_added
    const logs = await reqJson<{ items: Array<{ event_type: string }> }>('/api/auth/audit-logs', {
      cookie: legacyCookie,
    });
    expect(logs.data.items.some((l) => l.event_type === 'email_added')).toBe(true);

    // Calling again when email is already set returns 409
    const secondTry = await reqJson('/api/auth/email', {
      method: 'POST',
      cookie: legacyCookie,
      body: { email: 'another@example.com' },
    });
    expect(secondTry.status).toBe(409);
  });
});
