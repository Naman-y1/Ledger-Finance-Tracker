import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import zlib from 'node:zlib';
import { createApp } from '../server/app.js';
import { generateTotpCode } from '../server/services/totp.js';
import { decryptAtRest, encryptAtRest, isEncryptedAtRest } from '../server/services/crypto.js';
import { parseXlsxBuffer } from '../server/services/excelParser.js';
import { parseStatementFile } from '../server/services/statementParser.js';
import { isInternalSystemError } from '../server/services/errors.js';
import { createTestDb, type TestDbHandle } from './helpers/createTestDb.js';

let handle: TestDbHandle;
let server: Server;
let baseUrl: string;

const TEST_ENC_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
const PREVIOUS_ENC_KEY = process.env.APP_ENCRYPTION_KEY;

function getCookiePair(res: Response): string {
  const header = res.headers.get('set-cookie') ?? '';
  return header.split(';')[0] ?? '';
}

async function reqRaw(
  path: string,
  opts?: {
    method?: string;
    body?: string | unknown;
    cookie?: string;
    headers?: Record<string, string>;
    rawBody?: boolean;
  }
) {
  const headers: Record<string, string> = {
    ...(opts?.rawBody ? {} : { 'Content-Type': 'application/json' }),
    ...(opts?.cookie ? { Cookie: opts.cookie } : {}),
    ...(opts?.headers ?? {}),
  };

  const res = await fetch(`${baseUrl}${path}`, {
    method: opts?.method ?? 'GET',
    headers,
    body:
      opts?.body === undefined
        ? undefined
        : opts?.rawBody
          ? String(opts.body)
          : JSON.stringify(opts.body),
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
    data,
    headers: res.headers,
    cookie: getCookiePair(res),
  };
}

/**
 * Builds a minimal valid uncompressed/deflate ZIP buffer in memory for ZIP-bomb tests.
 */
function buildZipArchive(files: Array<{ name: string; data: Buffer; deflate?: boolean }>): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const f of files) {
    const nameBuf = Buffer.from(f.name, 'utf8');
    const method = f.deflate ? 8 : 0;
    const payload = f.deflate ? zlib.deflateRawSync(f.data) : f.data;

    const local = Buffer.alloc(30 + nameBuf.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(payload.length, 18);
    local.writeUInt32LE(f.data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    nameBuf.copy(local, 30);

    const central = Buffer.alloc(46 + nameBuf.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(payload.length, 20);
    central.writeUInt32LE(f.data.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    nameBuf.copy(central, 46);

    localParts.push(local, payload);
    centralParts.push(central);
    offset += local.length + payload.length;
  }

  const centralDir = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);

  return Buffer.concat([...localParts, centralDir, eocd]);
}

beforeAll(async () => {
  process.env.APP_ENCRYPTION_KEY = TEST_ENC_KEY;
  handle = await createTestDb();
  const app = createApp(handle.db, {
    rateLimits: {
      signup: { windowMs: 60_000, maxRequests: 30 },
      login: { windowMs: 60_000, maxRequests: 30 },
      resetPassword: { windowMs: 60_000, maxRequests: 30 },
      twofaVerify: { windowMs: 60_000, maxRequests: 30 },
      sensitiveAuth: { windowMs: 60_000, maxRequests: 30 },
      heavyOperation: { windowMs: 60_000, maxRequests: 30 },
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
  if (PREVIOUS_ENC_KEY === undefined) {
    delete process.env.APP_ENCRYPTION_KEY;
  } else {
    process.env.APP_ENCRYPTION_KEY = PREVIOUS_ENC_KEY;
  }
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await handle.cleanup();
});

describe('Security Audit Regression Tests (F-01 through F-12)', () => {
  it('F-01: spoofed X-Forwarded-For headers cannot bypass rate limiting or forge session IPs', async () => {
    const strictApp = createApp(handle.db, {
      rateLimits: {
        login: { windowMs: 60_000, maxRequests: 3 },
      },
    });
    const strictServer = await new Promise<Server>((resolve) => {
      const s = strictApp.listen(0, '127.0.0.1', () => resolve(s));
    });
    const port = (strictServer.address() as AddressInfo).port;

    try {
      for (let i = 1; i <= 3; i++) {
        const res = await fetch(`http://127.0.0.1:${port}/api/auth/login`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Forwarded-For': `198.51.100.${i}`,
          },
          body: JSON.stringify({ username: `ghost_user_${i}`, password: 'WrongPassword1!' }),
        });
        expect(res.status).toBe(401);
      }

      // 4th request with a BRAND NEW spoofed X-Forwarded-For must STILL be rate-limited (429)
      const blocked = await fetch(`http://127.0.0.1:${port}/api/auth/login`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Forwarded-For': '203.0.113.99',
        },
        body: JSON.stringify({ username: 'ghost_user_4', password: 'WrongPassword1!' }),
      });
      expect(blocked.status).toBe(429);
    } finally {
      await new Promise<void>((resolve) => strictServer.close(() => resolve()));
    }
  });

  it('F-02, F-06 & F-10: TOTP encryption at rest, session rotation, 5-attempt lockout, and TOTP replay block', async () => {
    const signup = await reqRaw('/api/auth/signup', {
      method: 'POST',
      headers: { 'X-Forwarded-For': '203.0.113.77' },
      body: {
        username: 'sec_2fa_user',
        email: 'sec_2fa_user@example.com',
        password: 'StrongPassword1!',
      },
    });
    expect(signup.status).toBe(201);
    const oldCookie = signup.cookie;

    // Verify F-01: session IP ignores spoofed X-Forwarded-For
    const sessionsBefore = await reqRaw('/api/auth/sessions', { cookie: oldCookie });
    const sessionItems = (sessionsBefore.data as { items: Array<{ ip_address: string }> }).items;
    expect(sessionItems[0]?.ip_address).not.toBe('203.0.113.77');

    // Start 2FA setup
    const setup = await reqRaw('/api/auth/2fa/setup', { method: 'POST', cookie: oldCookie });
    expect(setup.status).toBe(200);
    const secret = (setup.data as { secret: string }).secret;

    // Verify F-06: pending secret is stored encrypted in MySQL
    const pendingRow = await handle.db.queryOne<{ totp_pending_secret: string }>(
      "SELECT totp_pending_secret FROM users WHERE username_lower = 'sec_2fa_user'"
    );
    expect(isEncryptedAtRest(pendingRow?.totp_pending_secret)).toBe(true);
    expect(pendingRow?.totp_pending_secret).not.toContain(secret);

    // Enable 2FA with T-1 step
    const nowMs = Date.now();
    const enableRes = await reqRaw('/api/auth/2fa/verify', {
      method: 'POST',
      cookie: oldCookie,
      body: { code: generateTotpCode(secret, nowMs - 30_000) },
    });
    expect(enableRes.status).toBe(200);
    const rotatedCookie = enableRes.cookie;
    expect(rotatedCookie).toContain('ledger_session=');
    expect(rotatedCookie).not.toBe(oldCookie);

    // Verify F-10: old pre-2FA session cookie was invalidated by rotation
    expect((await reqRaw('/api/auth/me', { cookie: oldCookie })).status).toBe(401);
    expect((await reqRaw('/api/auth/me', { cookie: rotatedCookie })).status).toBe(200);

    // Verify F-06: active totp_secret is encrypted at rest
    const activeRow = await handle.db.queryOne<{ totp_secret: string }>(
      "SELECT totp_secret FROM users WHERE username_lower = 'sec_2fa_user'"
    );
    expect(isEncryptedAtRest(activeRow?.totp_secret)).toBe(true);
    expect(decryptAtRest(activeRow!.totp_secret)).toBe(secret);

    // Verify F-02: 5 failed 2FA attempts lock out and delete the challenge
    const loginCh1 = await reqRaw('/api/auth/login', {
      method: 'POST',
      body: {
        username: 'sec_2fa_user',
        email: 'sec_2fa_user@example.com',
        password: 'StrongPassword1!',
      },
    });
    const challenge1 = (loginCh1.data as { challenge_token: string }).challenge_token;
    for (let i = 0; i < 5; i++) {
      const fail = await reqRaw('/api/auth/login/2fa', {
        method: 'POST',
        body: { challenge_token: challenge1, code: '000001' },
      });
      expect(fail.status).toBe(401);
    }

    // Even the VALID TOTP code must now be rejected because challenge1 was destroyed after 5 failures
    const afterLockout = await reqRaw('/api/auth/login/2fa', {
      method: 'POST',
      body: { challenge_token: challenge1, code: generateTotpCode(secret, nowMs) },
    });
    expect(afterLockout.status).toBe(401);

    // Verify F-02: TOTP code replay protection within the same 30s step
    const loginCh2 = await reqRaw('/api/auth/login', {
      method: 'POST',
      body: {
        username: 'sec_2fa_user',
        email: 'sec_2fa_user@example.com',
        password: 'StrongPassword1!',
      },
    });
    const stepZeroCode = generateTotpCode(secret, nowMs);
    const firstUse = await reqRaw('/api/auth/login/2fa', {
      method: 'POST',
      body: {
        challenge_token: (loginCh2.data as { challenge_token: string }).challenge_token,
        code: stepZeroCode,
      },
    });
    expect(firstUse.status).toBe(200);

    const loginCh3 = await reqRaw('/api/auth/login', {
      method: 'POST',
      body: {
        username: 'sec_2fa_user',
        email: 'sec_2fa_user@example.com',
        password: 'StrongPassword1!',
      },
    });
    const replayAttempt = await reqRaw('/api/auth/login/2fa', {
      method: 'POST',
      body: {
        challenge_token: (loginCh3.data as { challenge_token: string }).challenge_token,
        code: stepZeroCode,
      },
    });
    expect(replayAttempt.status).toBe(401);

    // Verify F-02: authenticated sensitive auth endpoints (e.g. change-password) are rate-limited
    const strictAuthApp = createApp(handle.db, {
      rateLimits: {
        sensitiveAuth: { windowMs: 60_000, maxRequests: 2 },
      },
    });
    const strictAuthServer = await new Promise<Server>((resolve) => {
      const s = strictAuthApp.listen(0, '127.0.0.1', () => resolve(s));
    });
    const authPort = (strictAuthServer.address() as AddressInfo).port;
    try {
      for (let i = 0; i < 2; i++) {
        const res = await fetch(`http://127.0.0.1:${authPort}/api/auth/change-password`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Cookie: firstUse.cookie },
          body: JSON.stringify({ currentPassword: 'WrongPassword1!', newPassword: 'NewPassword123!' }),
        });
        expect(res.status).toBe(401);
      }
      const limited = await fetch(`http://127.0.0.1:${authPort}/api/auth/change-password`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: firstUse.cookie },
        body: JSON.stringify({ currentPassword: 'WrongPassword1!', newPassword: 'NewPassword123!' }),
      });
      expect(limited.status).toBe(429);
    } finally {
      await new Promise<void>((resolve) => strictAuthServer.close(() => resolve()));
    }
  });

  it('F-03: sets defensive security headers, strict CSP without unsafe-inline scripts, and enforces 1 MB default JSON limit', async () => {
    const res = await reqRaw('/api/health');
    expect(res.status).toBe(200);
    expect(res.headers.get('x-powered-by')).toBeNull();
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('x-frame-options')).toBe('DENY');
    expect(res.headers.get('referrer-policy')).toBe('strict-origin-when-cross-origin');
    const csp = res.headers.get('content-security-policy') ?? '';
    expect(csp).toContain("script-src 'self'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).not.toContain("script-src 'self' 'unsafe-inline'");

    // Oversized > 1 MB JSON body sent to a non-upload route must be rejected with 413
    const bigPayload = JSON.stringify({ username: 'a', password: 'x'.repeat(1_200_000) });
    const tooLarge = await reqRaw('/api/auth/login', {
      method: 'POST',
      body: bigPayload,
      rawBody: true,
      headers: { 'Content-Type': 'application/json' },
    });
    expect(tooLarge.status).toBe(413);
  });

  it('F-04: blocks cumulative .xlsx ZIP bombs and runs linear-time parsing on malformed unclosed HTML/XML tags', async () => {
    // 1) Multi-entry ZIP bomb: 3 entries x 18 MB uncompressed = 54 MB (> 40 MB cumulative budget, each < 25 MB)
    const bigSheet = Buffer.from('<worksheet><sheetData>' + 'A'.repeat(18 * 1024 * 1024) + '</sheetData></worksheet>');
    const zipBomb = buildZipArchive([
      { name: 'xl/workbook.xml', data: Buffer.from('<workbook><sheets><sheet name="S1" r:id="rId1"/></sheets></workbook>'), deflate: true },
      { name: 'xl/worksheets/sheet1.xml', data: bigSheet, deflate: true },
      { name: 'xl/worksheets/sheet2.xml', data: bigSheet, deflate: true },
      { name: 'xl/worksheets/sheet3.xml', data: bigSheet, deflate: true },
    ]);
    expect(() => parseXlsxBuffer(zipBomb)).toThrow(/decompression limit/i);

    // 2) Malformed unclosed <tr tags ReDoS payload must finish quickly (< 500 ms)
    const evilHtml = '<table>' + '<tr '.repeat(40_000);
    const start = performance.now();
    await expect(
      parseStatementFile({
        filename: 'malformed.xls',
        data_base64: Buffer.from(evilHtml, 'utf8').toString('base64'),
      })
    ).rejects.toThrow();
    const elapsedMs = performance.now() - start;
    expect(elapsedMs).toBeLessThan(500);
  });

  it('F-05: serves PDF receipts with sandbox CSP + attachment disposition and enforces per-transaction quota', async () => {
    const signup = await reqRaw('/api/auth/signup', {
      method: 'POST',
      body: {
        username: 'sec_receipt_user',
        email: 'sec_receipt_user@example.com',
        password: 'StrongPassword1!',
      },
    });
    const cookie = signup.cookie;

    const accRes = await reqRaw('/api/accounts', {
      method: 'POST',
      cookie,
      body: { name: 'Cash', type: 'cash', currency: 'NPR', initial_balance_minor: 100000 },
    });
    const accountId = (accRes.data as { id: string }).id;

    const txRes = await reqRaw('/api/transactions', {
      method: 'POST',
      cookie,
      body: {
        account_id: accountId,
        type: 'expense',
        amount_minor: 5000,
        date: '2026-12-10',
        merchant: 'Receipt Test Shop',
      },
    });
    expect(txRes.status).toBe(201);
    const txId = (txRes.data as { transaction: { id: string } }).transaction.id;

    // Upload a valid minimal PDF header (> 12 bytes)
    const pdfBase64 = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF\n').toString('base64');
    const upPdf = await reqRaw(`/api/receipts/transaction/${txId}`, {
      method: 'POST',
      cookie,
      body: { filename: 'statement.pdf', data_base64: pdfBase64 },
    });
    expect(upPdf.status).toBe(201);
    const receiptId = (upPdf.data as { id: string }).id;

    const dl = await fetch(`${baseUrl}/api/receipts/${receiptId}/file`, {
      headers: { Cookie: cookie },
    });
    expect(dl.status).toBe(200);
    expect(dl.headers.get('x-content-type-options')).toBe('nosniff');
    expect(dl.headers.get('content-security-policy')).toBe("default-src 'none'; sandbox");
    expect(dl.headers.get('content-disposition')).toMatch(/^attachment;/);

    // Upload 9 more valid PNGs (reaching quota of 10), then the 11th must fail with 400
    const tinyPng = Buffer.from(
      '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082',
      'hex'
    ).toString('base64');
    for (let i = 0; i < 9; i++) {
      const r = await reqRaw(`/api/receipts/transaction/${txId}`, {
        method: 'POST',
        cookie,
        body: { filename: `img-${i}.png`, data_base64: tinyPng },
      });
      expect(r.status).toBe(201);
    }
    const eleventh = await reqRaw(`/api/receipts/transaction/${txId}`, {
      method: 'POST',
      cookie,
      body: { filename: 'overflow.png', data_base64: tinyPng },
    });
    expect(eleventh.status).toBe(400);
    expect((eleventh.data as { error: string }).error).toMatch(/Maximum 10 receipts/i);
  });

  it('F-06 & F-07: AES-256-GCM tamper detection and internal DB error classification', () => {
    const cipher = encryptAtRest('JBSWY3DPEHPK3PXP');
    expect(isEncryptedAtRest(cipher)).toBe(true);
    expect(decryptAtRest(cipher)).toBe('JBSWY3DPEHPK3PXP');
    // Legacy plaintext transparently passes through
    expect(decryptAtRest('PLAINSECRET12345')).toBe('PLAINSECRET12345');
    // Tampering with ciphertext fails auth tag verification
    const tampered = cipher.slice(0, -2) + (cipher.endsWith('AA') ? 'BB' : 'AA');
    expect(() => decryptAtRest(tampered)).toThrow();

    // Verify internal MySQL errors are flagged as system errors (masked with generic 500)
    expect(
      isInternalSystemError({ code: 'ER_NO_SUCH_TABLE', sqlMessage: "Table 'db.x' doesn't exist" })
    ).toBe(true);
    expect(isInternalSystemError(new Error('Transaction not found'))).toBe(false);
  });

  it('F-08: blocks cross-origin CSRF mutations, cross-site Sec-Fetch-Site, and HTML form Content-Types', async () => {
    const crossOrigin = await reqRaw('/api/auth/logout', {
      method: 'POST',
      headers: { Origin: 'https://evil-attacker.example' },
    });
    expect(crossOrigin.status).toBe(403);

    const crossSiteFetch = await reqRaw('/api/auth/logout', {
      method: 'POST',
      headers: { 'Sec-Fetch-Site': 'cross-site' },
    });
    expect(crossSiteFetch.status).toBe(403);

    const formPost = await reqRaw('/api/auth/logout', {
      method: 'POST',
      rawBody: true,
      body: 'foo=bar',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    });
    expect(formPost.status).toBe(415);

    // Same-origin Origin succeeds
    const sameOrigin = await reqRaw('/api/auth/logout', {
      method: 'POST',
      headers: { Origin: baseUrl },
    });
    expect(sameOrigin.status).toBe(200);
  });

  it('F-09 & F-11: rejects out-of-horizon recurring dates, oversized arrays, escapes LIKE wildcards, and reassigns splits', async () => {
    const signup = await reqRaw('/api/auth/signup', {
      method: 'POST',
      body: {
        username: 'sec_bounds_user',
        email: 'sec_bounds_user@example.com',
        password: 'StrongPassword1!',
      },
    });
    const cookie = signup.cookie;

    // Invalid / far-future recurring dates rejected
    expect((await reqRaw('/api/recurring?asOf=not-a-date', { cookie })).status).toBe(400);
    expect((await reqRaw('/api/recurring?asOf=2099-12-31', { cookie })).status).toBe(400);
    expect(
      (await reqRaw('/api/recurring/run', { method: 'POST', cookie, body: { upToDate: '2099-01-01' } }))
        .status
    ).toBe(400);

    // Oversized reconcile transaction_ids rejected (> 2000)
    const tooManyIds = Array.from({ length: 2001 }, (_, i) => `tx-${i}`);
    expect(
      (
        await reqRaw('/api/transactions/reconcile', {
          method: 'POST',
          cookie,
          body: {
            account_id: 'acc-1',
            statement_date: '2026-12-31',
            statement_balance_minor: 0,
            transaction_ids: tooManyIds,
          },
        })
      ).status
    ).toBe(400);

    // Setup account + two expense categories for LIKE escaping & split reassignment tests
    const accRes = await reqRaw('/api/accounts', {
      method: 'POST',
      cookie,
      body: { name: 'Bank', type: 'bank', currency: 'NPR', initial_balance_minor: 500000 },
    });
    const accountId = (accRes.data as { id: string }).id;

    const catsRes = await reqRaw('/api/categories', { cookie });
    const expenseCats = (catsRes.data as { items: Array<{ id: string; type: string }> }).items.filter(
      (c) => c.type === 'expense'
    );
    const catA = expenseCats[0].id;
    const catB = expenseCats[1].id;

    // LIKE wildcard escaping: '%' must only match literal '%'
    await reqRaw('/api/transactions', {
      method: 'POST',
      cookie,
      body: {
        account_id: accountId,
        type: 'expense',
        amount_minor: 1000,
        date: '2026-12-05',
        merchant: '100% Pure Coffee',
        category_id: catA,
      },
    });
    await reqRaw('/api/transactions', {
      method: 'POST',
      cookie,
      body: {
        account_id: accountId,
        type: 'expense',
        amount_minor: 2000,
        date: '2026-12-06',
        merchant: 'Pure Tea House',
        splits: [
          { category_id: catA, amount_minor: 1200, note: 'Tea leaves' },
          { category_id: catB, amount_minor: 800, note: 'Snacks' },
        ],
      },
    });

    const searchPercent = await reqRaw('/api/transactions?search=%25', { cookie });
    expect(searchPercent.status).toBe(200);
    const matched = (searchPercent.data as { items: Array<{ merchant: string }> }).items;
    expect(matched.length).toBe(1);
    expect(matched[0].merchant).toBe('100% Pure Coffee');

    // F-11: deleting catA with mode=reassign must also reassign child transaction_splits to catB
    const delCat = await reqRaw(
      `/api/categories/${catA}?mode=reassign&targetCategoryId=${catB}`,
      { method: 'DELETE', cookie }
    );
    expect(delCat.status).toBe(200);

    const afterTx = await reqRaw('/api/transactions?search=Tea', { cookie });
    const teaTx = (
      afterTx.data as { items: Array<{ splits: Array<{ category_id: string | null }> }> }
    ).items[0];
    expect(teaTx.splits.length).toBe(2);
    expect(teaTx.splits.every((s) => s.category_id === catB)).toBe(true);
  });
});
