import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import { createApp } from '../server/app.js';
import { generateTotpCode } from '../server/services/totp.js';
import { adToBs, bsToAd, getBsMonthBounds, shiftBsMonth } from '../shared/bsCalendar.js';
import { convertMinorWithRateMicros, formatMinor, parseRateToMicros } from '../shared/money.js';
import { parseWalletSmsText } from '../shared/walletParser.js';
import { createTestDb, type TestDbHandle } from './helpers/createTestDb.js';

let handle: TestDbHandle;
let server: Server;
let baseUrl: string;

function extractCookie(res: Response): string {
  const raw = res.headers.get('set-cookie') ?? '';
  return raw.split(';')[0] ?? '';
}

async function reqJson<T>(
  urlPath: string,
  opts?: { method?: string; body?: unknown; cookie?: string; userAgent?: string }
): Promise<{ status: number; data: T; headers: Headers; cookie: string }> {
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method: opts?.method ?? 'GET',
    headers: {
      'Content-Type': 'application/json',
      ...(opts?.cookie ? { Cookie: opts.cookie } : {}),
      ...(opts?.userAgent ? { 'User-Agent': opts.userAgent } : {}),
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
    cookie: extractCookie(res),
  };
}

// Valid minimal 1x1 PNG buffer (starts with exact PNG magic bytes)
const VALID_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

beforeAll(async () => {
  handle = await createTestDb();
  const app = createApp(handle.db, {
    rateLimits: {
      signup: { windowMs: 60_000, maxRequests: 100 },
      login: { windowMs: 60_000, maxRequests: 100 },
      resetPassword: { windowMs: 60_000, maxRequests: 100 },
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
  // Clean up any temporary receipt directory created during test runs
  const uploadsDir = path.resolve(process.cwd(), 'uploads');
  if (fs.existsSync(uploadsDir)) {
    fs.rmSync(uploadsDir, { recursive: true, force: true });
  }
});

describe('Regional Nepal Utilities (BS Calendar, Lakh/Crore, FX BigInt, Wallet SMS Parser)', () => {
  it('converts AD <-> BS accurately and computes exact BS month boundaries', () => {
    expect(bsToAd(2080, 1, 1)).toBe('2023-04-14');
    expect(bsToAd(2081, 1, 1)).toBe('2024-04-13');
    expect(bsToAd(2082, 1, 1)).toBe('2025-04-14');
    expect(bsToAd(2083, 1, 1)).toBe('2026-04-14');
    expect(adToBs('2026-12-31')).toEqual({ year: 2083, month: 9, day: 16 });

    const poushBounds = getBsMonthBounds('2083-09');
    expect(poushBounds).toEqual({ start: '2026-12-16', end: '2027-01-14' });
    expect(shiftBsMonth('2083-01', -1)).toBe('2082-12');
    expect(shiftBsMonth('2083-12', 1)).toBe('2084-01');
  });

  it('formats NPR using South Asian Lakh/Crore grouping and converts FX via exact BigInt', () => {
    expect(formatMinor(12_500_000, 'NPR', { numberFormat: 'south_asian' })).toBe('Rs 1,25,000.00');
    expect(formatMinor(12_500_000, 'NPR', { numberFormat: 'standard' })).toBe('Rs 125,000.00');
    expect(formatMinor(1_500_000_000, 'NPR', { numberFormat: 'south_asian', compact: true })).toBe(
      'Rs 1.5Cr'
    );
    expect(formatMinor(25_000_000, 'NPR', { numberFormat: 'south_asian', compact: true })).toBe(
      'Rs 2.5L'
    );

    const rate = parseRateToMicros('136.50');
    expect(rate).toBe(136_500_000);
    expect(convertMinorWithRateMicros(10_000, rate!)).toBe(1_365_000); // $100 -> Rs 13,650.00
  });

  it('parses eSewa, Khalti, connectIPS, and local bank SMS alerts accurately', () => {
    const esewa = parseWalletSmsText(
      'You have paid NPR 1,450.50 to WorldLink Communications via eSewa on 2026-12-20. Ref: ESW9981'
    );
    expect(esewa).not.toBeNull();
    expect(esewa?.provider).toBe('eSewa');
    expect(esewa?.type).toBe('expense');
    expect(esewa?.amount_minor).toBe(145_050);
    expect(esewa?.date).toBe('2026-12-20');
    expect(esewa?.merchant).toContain('WorldLink');

    const bankCredit = parseWalletSmsText(
      'Dear customer, your Nabil Bank A/C has been credited by Rs. 75,000.00 from Acme Tech on 2026-12-01.'
    );
    expect(bankCredit).not.toBeNull();
    expect(bankCredit?.provider).toBe('Bank SMS');
    expect(bankCredit?.type).toBe('income');
    expect(bankCredit?.amount_minor).toBe(7_500_000);
  });
});

describe('6-Pillar Full-Stack Features & Multi-User Isolation', () => {
  let cookieA = '';
  let cookieB = '';
  let userAId = '';
  let recoveryCodesA: string[] = [];

  let bankA = '';
  let savingsA = '';
  let cardA = '';
  let usdAccA = '';
  let groceriesCatA = '';
  let shoppingCatA = '';
  let diningCatA = '';

  let recurringRuleIdA = '';
  let pendingItemIdA = '';
  let goalIdA = '';
  let fxRateIdA = '';
  let receiptIdA = '';
  let ruleIdA = '';
  let txIdA = '';

  beforeAll(async () => {
    // Sign up User A and User B
    const a = await reqJson<{ user: { id: string }; recoveryCodes: string[] }>('/api/auth/signup', {
      method: 'POST',
      body: {
        username: 'pillar_a',
        email: 'pillar_a@example.com',
        password: 'StrongPasswordA1!',
        currency: 'NPR',
      },
      userAgent: 'Mozilla/5.0 (Windows NT 10.0) Chrome/130.0',
    });
    expect(a.status).toBe(201);
    cookieA = a.cookie;
    userAId = a.data.user.id;
    recoveryCodesA = a.data.recoveryCodes;

    const b = await reqJson<{ user: { id: string } }>('/api/auth/signup', {
      method: 'POST',
      body: {
        username: 'pillar_b',
        email: 'pillar_b@example.com',
        password: 'StrongPasswordB1!',
        currency: 'NPR',
      },
    });
    expect(b.status).toBe(201);
    cookieB = b.cookie;

    // Create User A's accounts (NPR bank, NPR savings, NPR credit card with negative balance, USD bank)
    const mkAcc = async (name: string, type: string, currency: string, init: number) => {
      const r = await reqJson<{ id: string }>('/api/accounts', {
        method: 'POST',
        cookie: cookieA,
        body: { name, type, currency, initial_balance_minor: init },
      });
      expect(r.status).toBe(201);
      return r.data.id;
    };
    bankA = await mkAcc('Nabil Bank', 'bank', 'NPR', 10_000_000); // Rs 100,000
    savingsA = await mkAcc('Emergency Savings', 'savings', 'NPR', 5_000_000); // Rs 50,000
    cardA = await mkAcc('Credit Card', 'card', 'NPR', -1_000_000); // -Rs 10,000 liability
    usdAccA = await mkAcc('USD Freelance', 'bank', 'USD', 10_000); // $100.00

    const catsA = await reqJson<{ items: Array<{ id: string; name: string }> }>('/api/categories', {
      cookie: cookieA,
    });
    groceriesCatA = catsA.data.items.find((c) => c.name === 'Groceries')!.id;
    shoppingCatA = catsA.data.items.find((c) => c.name === 'Shopping')!.id;
    diningCatA = catsA.data.items.find((c) => c.name === 'Dining')!.id;
  });

  it('Pillar 2: persists calendar_system=bs & number_format=south_asian and computes exact BS month boundaries', async () => {
    const upd = await reqJson<{ calendar_system: string; number_format: string }>('/api/settings', {
      method: 'PATCH',
      cookie: cookieA,
      body: { calendar_system: 'bs', number_format: 'south_asian' },
    });
    expect(upd.status).toBe(200);
    expect(upd.data.calendar_system).toBe('bs');
    expect(upd.data.number_format).toBe('south_asian');

    // 2026-12-15 is Mangsir 29, 2083 (2083-08); 2026-12-16 is Poush 1, 2083 (2083-09)
    await reqJson('/api/transactions', {
      method: 'POST',
      cookie: cookieA,
      body: {
        type: 'expense',
        account_id: bankA,
        category_id: groceriesCatA,
        amount_minor: 50_000,
        date: '2026-12-15',
        merchant: 'Mangsir Grocer',
        note: '',
      },
    });
    await reqJson('/api/transactions', {
      method: 'POST',
      cookie: cookieA,
      body: {
        type: 'expense',
        account_id: bankA,
        category_id: groceriesCatA,
        amount_minor: 75_000,
        date: '2026-12-16',
        merchant: 'Poush Grocer',
        note: '',
      },
    });

    // Check Poush 2083 (2083-09) budget & dashboard: only the 75,000 entry falls inside Poush!
    const bsBudgets = await reqJson<{
      items: Array<{ category_id: string; spent_minor: number }>;
    }>('/api/budgets?month=2083-09&calendar=bs', { cookie: cookieA });
    expect(bsBudgets.status).toBe(200);
    const grocPoush = bsBudgets.data.items.find((i) => i.category_id === groceriesCatA);
    expect(grocPoush?.spent_minor).toBe(75_000);

    const bsMangsir = await reqJson<{
      items: Array<{ category_id: string; spent_minor: number }>;
    }>('/api/budgets?month=2083-08&calendar=bs', { cookie: cookieA });
    const grocMangsir = bsMangsir.data.items.find((i) => i.category_id === groceriesCatA);
    expect(grocMangsir?.spent_minor).toBe(50_000);
  });

  it('Pillar 3: supports multi-category splits (enforcing exact sum), receipt magic-byte vault + disk cleanup, and shared owed expenses', async () => {
    // 1. Reject mismatched split sum
    const badSplit = await reqJson('/api/transactions', {
      method: 'POST',
      cookie: cookieA,
      body: {
        type: 'expense',
        account_id: bankA,
        amount_minor: 300_000,
        date: '2026-12-18',
        merchant: 'Bhat-Bhateni',
        note: 'Supermarket',
        splits: [
          { category_id: groceriesCatA, amount_minor: 200_000, note: 'Food' },
          { category_id: shoppingCatA, amount_minor: 50_000, note: 'Household' },
        ],
      },
    });
    expect(badSplit.status).toBe(400);

    // 2. Accept exact minor-unit split sum (2000 + 1000 = 3000)
    const goodSplit = await reqJson<{
      transaction: { id: string; splits: Array<{ category_id: string; amount_minor: number }> };
    }>('/api/transactions', {
      method: 'POST',
      cookie: cookieA,
      body: {
        type: 'expense',
        account_id: bankA,
        amount_minor: 300_000,
        date: '2026-12-18',
        merchant: 'Bhat-Bhateni',
        note: 'Split run',
        splits: [
          { category_id: groceriesCatA, amount_minor: 200_000, note: 'Groceries' },
          { category_id: shoppingCatA, amount_minor: 100_000, note: 'Toiletries' },
        ],
      },
    });
    expect(goodSplit.status).toBe(201);
    expect(goodSplit.data.transaction.splits).toHaveLength(2);
    txIdA = goodSplit.data.transaction.id;

    // Verify Poush 2083 budgets credit 200,000 to Groceries (+75,000 = 275,000) and 100,000 to Shopping
    const budgetsAfterSplit = await reqJson<{
      items: Array<{ category_id: string; spent_minor: number }>;
    }>('/api/budgets?month=2083-09&calendar=bs', { cookie: cookieA });
    expect(
      budgetsAfterSplit.data.items.find((i) => i.category_id === groceriesCatA)?.spent_minor
    ).toBe(275_000);
    expect(
      budgetsAfterSplit.data.items.find((i) => i.category_id === shoppingCatA)?.spent_minor
    ).toBe(100_000);

    // 3. Receipt Vault: reject spoofed script masquerading as .jpg
    const badReceipt = await reqJson(`/api/receipts/transaction/${txIdA}`, {
      method: 'POST',
      cookie: cookieA,
      body: {
        filename: 'evil.jpg',
        data_base64: Buffer.from('<script>alert(1)</script>').toString('base64'),
      },
    });
    expect(badReceipt.status).toBe(400);

    // Upload real PNG
    const goodReceipt = await reqJson<{ id: string; mime_type: string }>(
      `/api/receipts/transaction/${txIdA}`,
      {
        method: 'POST',
        cookie: cookieA,
        body: { filename: 'bill.png', data_base64: VALID_PNG_BASE64 },
      }
    );
    expect(goodReceipt.status).toBe(201);
    expect(goodReceipt.data.mime_type).toBe('image/png');
    receiptIdA = goodReceipt.data.id;

    // Download receipt with nosniff header
    const dl = await fetch(`${baseUrl}/api/receipts/${receiptIdA}/file`, {
      headers: { Cookie: cookieA },
    });
    expect(dl.status).toBe(200);
    expect(dl.headers.get('x-content-type-options')).toBe('nosniff');

    // Verify receipt file exists on disk and gets cleaned up when a temp tx is deleted
    const tempTx = await reqJson<{ transaction: { id: string } }>('/api/transactions', {
      method: 'POST',
      cookie: cookieA,
      body: {
        type: 'expense',
        account_id: bankA,
        category_id: diningCatA,
        amount_minor: 10_000,
        date: '2026-12-19',
        merchant: 'Temp Cafe',
        note: '',
      },
    });
    const tempRec = await reqJson<{ id: string }>(
      `/api/receipts/transaction/${tempTx.data.transaction.id}`,
      {
        method: 'POST',
        cookie: cookieA,
        body: { filename: 'temp.png', data_base64: VALID_PNG_BASE64 },
      }
    );
    const dbRec = await handle.db.queryOne<{ storage_key: string }>(
      'SELECT storage_key FROM receipts WHERE id = ?',
      [tempRec.data.id]
    );
    const diskPath = path.resolve(process.cwd(), 'uploads', dbRec!.storage_key);
    expect(fs.existsSync(diskPath)).toBe(true);

    await reqJson(`/api/transactions/${tempTx.data.transaction.id}`, {
      method: 'DELETE',
      cookie: cookieA,
    });
    expect(fs.existsSync(diskPath)).toBe(false);

    // 4. Shared Expense ("Who Owes Me"): Rs 4,000 paid, Rs 3,000 owed -> personal Dining spend is Rs 1,000
    const shared = await reqJson<{ transaction: { id: string } }>('/api/transactions', {
      method: 'POST',
      cookie: cookieA,
      body: {
        type: 'expense',
        account_id: bankA,
        category_id: diningCatA,
        amount_minor: 400_000,
        date: '2026-12-20',
        merchant: 'Group Dinner',
        note: 'Split with 3 friends',
        reimbursement_status: 'owed',
        reimbursement_counterparty: 'Friends',
        reimbursable_minor: 300_000,
      },
    });
    expect(shared.status).toBe(201);

    const dashAfterShared = await reqJson<{
      shared_owed_summary: { owed_minor: number; owed_count: number };
      spending_by_category: Array<{ category_id: string; amount_minor: number }>;
    }>('/api/dashboard?month=2083-09&calendar=bs', { cookie: cookieA });
    expect(dashAfterShared.data.shared_owed_summary.owed_minor).toBe(300_000);
    expect(dashAfterShared.data.shared_owed_summary.owed_count).toBe(1);
    const diningSpend = dashAfterShared.data.spending_by_category.find(
      (c) => c.category_id === diningCatA
    );
    expect(diningSpend?.amount_minor).toBe(100_000); // Rs 4,000 - Rs 3,000 owed = Rs 1,000 personal
  });

  it('Pillar 1: schedules recurring rules (last-day, auto-post idempotency, review inbox, recurring transfer) and projects EOM cash flow', async () => {
    // 1. Auto-post recurring transfer Bank -> Savings
    const transferRule = await reqJson<{ id: string }>('/api/recurring', {
      method: 'POST',
      cookie: cookieA,
      body: {
        name: 'Monthly SIP Savings Move',
        type: 'transfer',
        account_id: bankA,
        to_account_id: savingsA,
        amount_minor: 500_000,
        frequency: 'monthly',
        is_last_day_of_month: true,
        start_date: '2026-11-30',
        post_mode: 'auto',
      },
    });
    expect(transferRule.status).toBe(201);
    recurringRuleIdA = transferRule.data.id;

    // 2. Pending review bill
    const reviewRule = await reqJson<{ id: string }>('/api/recurring', {
      method: 'POST',
      cookie: cookieA,
      body: {
        name: 'WorldLink Fiber',
        type: 'expense',
        account_id: bankA,
        category_id: shoppingCatA,
        amount_minor: 150_000,
        frequency: 'monthly',
        day_of_month: 25,
        start_date: '2026-12-25',
        post_mode: 'review',
      },
    });
    expect(reviewRule.status).toBe(201);

    // Run due check up to 2026-12-26 -> posts Nov 30 transfer automatically, queues Dec 25 bill for review
    const run1 = await reqJson<{
      autoPosted: number;
      queuedForReview: number;
      pending: Array<{ id: string; rule_name: string }>;
    }>('/api/recurring/run', {
      method: 'POST',
      cookie: cookieA,
      body: { upToDate: '2026-12-26' },
    });
    expect(run1.status).toBe(200);
    expect(run1.data.autoPosted).toBe(1);
    expect(run1.data.queuedForReview).toBe(1);
    pendingItemIdA = run1.data.pending[0]!.id;

    // Idempotency check: re-running same date posts 0 and queues 0
    const run2 = await reqJson<{ autoPosted: number; queuedForReview: number }>(
      '/api/recurring/run',
      {
        method: 'POST',
        cookie: cookieA,
        body: { upToDate: '2026-12-26' },
      }
    );
    expect(run2.data.autoPosted).toBe(0);
    expect(run2.data.queuedForReview).toBe(0);

    // Approve pending bill with modified amount (160,000 instead of 150,000)
    const approved = await reqJson<{ transactionId: string }>(
      `/api/recurring/pending/${pendingItemIdA}/approve`,
      {
        method: 'POST',
        cookie: cookieA,
        body: { amount_minor: 160_000 },
      }
    );
    expect(approved.status).toBe(201);
    expect(approved.data.transactionId).toBeTruthy();

    // Verify Dashboard includes cash flow projection & upcoming bills
    const dash = await reqJson<{
      cash_flow_projection: {
        current_balance_minor: number;
        expected_income_minor: number;
        upcoming_bills_minor: number;
        projected_end_of_month_minor: number;
      };
    }>('/api/dashboard?month=2026-12&calendar=ad', { cookie: cookieA });
    expect(dash.status).toBe(200);
    const p = dash.data.cash_flow_projection;
    expect(p.projected_end_of_month_minor).toBe(
      p.current_balance_minor + p.expected_income_minor - p.upcoming_bills_minor
    );
  });

  it('Pillar 4: tracks savings goals (virtual + linked live sync), FX snapshots, and 12-month Net Worth history', async () => {
    // 1. Virtual goal + contribution + withdrawal
    const vGoal = await reqJson<{ id: string; effective_saved_minor: number }>('/api/goals', {
      method: 'POST',
      cookie: cookieA,
      body: {
        name: 'New Laptop',
        target_minor: 20_000_000,
        saved_minor: 2_000_000,
        deadline_date: '2027-12-31',
      },
    });
    expect(vGoal.status).toBe(201);
    goalIdA = vGoal.data.id;

    const afterAdd = await reqJson<{ effective_saved_minor: number; required_monthly_minor: number }>(
      `/api/goals/${goalIdA}/contribute`,
      { method: 'POST', cookie: cookieA, body: { delta_minor: 3_000_000 } }
    );
    expect(afterAdd.status).toBe(200);
    expect(afterAdd.data.effective_saved_minor).toBe(5_000_000);
    expect(afterAdd.data.required_monthly_minor).toBeGreaterThan(0);

    // 2. Linked Savings Account goal automatically mirrors live balance of Emergency Savings
    const preAccs = await reqJson<{ items: Array<{ id: string; live_balance_minor: number }> }>(
      '/api/accounts',
      { cookie: cookieA }
    );
    const liveSavingsBalance = preAccs.data.items.find((a) => a.id === savingsA)!.live_balance_minor;
    expect(liveSavingsBalance).toBeGreaterThanOrEqual(5_500_000);

    const linkedGoal = await reqJson<{ effective_saved_minor: number; linked_account_name: string }>(
      '/api/goals',
      {
        method: 'POST',
        cookie: cookieA,
        body: {
          name: 'Emergency Reserve',
          target_minor: 10_000_000,
          linked_account_id: savingsA,
        },
      }
    );
    expect(linkedGoal.status).toBe(201);
    expect(linkedGoal.data.linked_account_name).toBe('Emergency Savings');
    expect(linkedGoal.data.effective_saved_minor).toBe(liveSavingsBalance);

    // 3. Multi-currency FX snapshot: 1 USD = 140.00 NPR
    const fx = await reqJson<{ id: string }>('/api/fx', {
      method: 'PUT',
      cookie: cookieA,
      body: {
        from_currency: 'USD',
        to_currency: 'NPR',
        rate_micros: 140_000_000,
        effective_date: '2026-12-01',
      },
    });
    expect(fx.status).toBe(200);
    fxRateIdA = fx.data.id;

    // 4. Net Worth History (12M): verifies Assets, Liabilities (credit card), and Net Worth = Assets - Liabilities
    const rep = await reqJson<{
      net_worth_months: number;
      net_worth_series: Array<{
        assets_minor: number;
        liabilities_minor: number;
        net_worth_minor: number;
      }>;
    }>('/api/reports?month=2026-12&calendar=ad&netWorthMonths=12', { cookie: cookieA });
    expect(rep.status).toBe(200);
    expect(rep.data.net_worth_months).toBe(12);
    expect(rep.data.net_worth_series).toHaveLength(12);
    const last = rep.data.net_worth_series[11]!;
    expect(last.liabilities_minor).toBe(1_000_000); // Rs 10,000 credit card debt
    expect(last.net_worth_minor).toBe(last.assets_minor - last.liabilities_minor);
    // Native USD account stays untouched at 10,000 minor ($100.00) while NPR total converts at 140.00 -> 1,400,000 minor!
    const accs = await reqJson<{ items: Array<{ id: string; live_balance_minor: number }> }>(
      '/api/accounts',
      { cookie: cookieA }
    );
    expect(accs.data.items.find((a) => a.id === usdAccA)?.live_balance_minor).toBe(10_000);
  });

  it('Pillar 5: auto-categorization rules (manual + CSV preview), bulk actions, and statement reconciliation', async () => {
    // Create explicit rule: merchant contains "DARAZ" -> Shopping + tag "Online"
    const rule = await reqJson<{ id: string }>('/api/rules', {
      method: 'POST',
      cookie: cookieA,
      body: {
        name: 'Daraz orders',
        match_field: 'merchant',
        match_type: 'contains',
        pattern: 'DARAZ',
        tx_type: 'expense',
        category_id: shoppingCatA,
        tag: 'Online',
        priority: 10,
      },
    });
    expect(rule.status).toBe(201);
    ruleIdA = rule.data.id;

    // Evaluate against manual entry
    const evalRes = await reqJson<{
      match: { category_id: string; tag: string; rule_name: string } | null;
    }>('/api/rules/evaluate', {
      method: 'POST',
      cookie: cookieA,
      body: { merchant: 'DARAZ NEPAL ORDER #55', note: '', type: 'expense' },
    });
    expect(evalRes.data.match?.category_id).toBe(shoppingCatA);
    expect(evalRes.data.match?.tag).toBe('Online');

    // Evaluate inside CSV Import Step 3 preview
    const preview = await reqJson<{
      rows: Array<{ suggested_category_id: string | null; suggested_tags: string[] }>;
    }>('/api/imports/preview', {
      method: 'POST',
      cookie: cookieA,
      body: {
        account_id: bankA,
        headers: ['Date', 'Description', 'Amount'],
        rows: [['2026-12-22', 'DARAZ ELECTRONICS', '-2500.00']],
        mapping: {
          dateColumn: 'Date',
          merchantColumn: 'Description',
          amountMode: 'single',
          amountColumn: 'Amount',
          dateFormat: 'YYYY-MM-DD',
          signConvention: 'negative_expense',
        },
      },
    });
    expect(preview.status).toBe(200);
    expect(preview.data.rows[0]?.suggested_category_id).toBe(shoppingCatA);
    expect(preview.data.rows[0]?.suggested_tags).toContain('Online');

    // Bulk Edit: tag & mark cleared on txIdA
    const bulkTag = await reqJson<{ updated: number }>('/api/transactions/bulk', {
      method: 'POST',
      cookie: cookieA,
      body: { ids: [txIdA], action: 'add_tag', tag: 'Verified' },
    });
    expect(bulkTag.status).toBe(200);
    expect(bulkTag.data.updated).toBe(1);

    const bulkClear = await reqJson<{ updated: number }>('/api/transactions/bulk', {
      method: 'POST',
      cookie: cookieA,
      body: { ids: [txIdA], action: 'set_status', reconciliation_status: 'cleared' },
    });
    expect(bulkClear.status).toBe(200);

    // Statement Reconciliation Mode on savingsA matching exact live balance through 2026-12-31
    const savAccRes = await reqJson<{ items: Array<{ id: string; live_balance_minor: number }> }>(
      '/api/accounts',
      { cookie: cookieA }
    );
    const expectedSavingsBal = savAccRes.data.items.find((a) => a.id === savingsA)!.live_balance_minor;
    const savTxs = await reqJson<{ items: Array<{ id: string }> }>(
      `/api/transactions?accountId=${savingsA}&to=2026-12-31`,
      { cookie: cookieA }
    );
    const rec = await reqJson<{
      reconciled_count: number;
      reconciled_balance_minor: number;
      difference_minor: number;
    }>('/api/transactions/reconcile', {
      method: 'POST',
      cookie: cookieA,
      body: {
        account_id: savingsA,
        statement_date: '2026-12-31',
        statement_balance_minor: expectedSavingsBal,
        transaction_ids: savTxs.data.items.map((t) => t.id),
      },
    });
    expect(rec.status).toBe(200);
    expect(rec.data.reconciled_balance_minor).toBe(expectedSavingsBal);
    expect(rec.data.difference_minor).toBe(0);
  });

  it('Pillar 6: Active Sessions revoke, Optional TOTP 2FA (+ recovery code backup), and Audit Log', async () => {
    // Sign in second session for User A
    const login2 = await reqJson<{ user: { id: string } }>('/api/auth/login', {
      method: 'POST',
      body: { username: 'pillar_a', password: 'StrongPasswordA1!' },
      userAgent: 'Mozilla/5.0 (Macintosh) Firefox/128.0',
    });
    expect(login2.status).toBe(200);
    const secondCookie = login2.cookie;

    const sessions = await reqJson<{
      items: Array<{ id: string; is_current: boolean; device_label: string }>;
    }>('/api/auth/sessions', { cookie: cookieA });
    expect(sessions.status).toBe(200);
    expect(sessions.data.items.length).toBeGreaterThanOrEqual(2);
    const otherSession = sessions.data.items.find((s) => !s.is_current)!;
    expect(otherSession.device_label).toContain('Firefox');

    // Revoke second session from first session
    const rev = await reqJson(`/api/auth/sessions/${otherSession.id}`, {
      method: 'DELETE',
      cookie: cookieA,
    });
    expect(rev.status).toBe(200);

    // Revoked session is immediately rejected
    const revokedCheck = await reqJson('/api/auth/me', { cookie: secondCookie });
    expect(revokedCheck.status).toBe(401);

    // Setup & enable TOTP 2FA
    const setup = await reqJson<{ secret: string; qr_svg: string }>('/api/auth/2fa/setup', {
      method: 'POST',
      cookie: cookieA,
    });
    expect(setup.status).toBe(200);
    expect(setup.data.secret.length).toBeGreaterThanOrEqual(16);
    expect(setup.data.qr_svg).toContain('<svg');

    // Use strictly ascending TOTP steps within the +/-1 step skew window
    // so RFC 6238 replay protection allows setup -> login -> disable in one fast test
    const nowMs = Date.now();
    const validTotp = generateTotpCode(setup.data.secret, nowMs - 30_000);
    const verified = await reqJson<{ user: { totp_enabled: boolean } }>('/api/auth/2fa/verify', {
      method: 'POST',
      cookie: cookieA,
      body: { code: validTotp },
    });
    expect(verified.status).toBe(200);
    expect(verified.data.user.totp_enabled).toBe(true);
    // Session rotates when enabling 2FA (browser adopts Set-Cookie automatically)
    if (verified.cookie) cookieA = verified.cookie;

    // Login now requires 2FA challenge step (must NOT issue session cookie yet!)
    const login2fa = await reqJson<{ requires_2fa?: boolean; challenge_token?: string }>(
      '/api/auth/login',
      {
        method: 'POST',
        body: { username: 'pillar_a', password: 'StrongPasswordA1!' },
      }
    );
    expect(login2fa.status).toBe(200);
    expect(login2fa.data.requires_2fa).toBe(true);
    expect(login2fa.data.challenge_token).toBeTruthy();
    expect(login2fa.cookie).toBe('');

    // Reject bad TOTP code
    const bad2fa = await reqJson('/api/auth/login/2fa', {
      method: 'POST',
      body: { challenge_token: login2fa.data.challenge_token, code: '000000' },
    });
    expect(bad2fa.status).toBe(401);

    // Succeed with valid TOTP code
    const ok2fa = await reqJson<{ user: { username: string }; used_recovery_code: boolean }>(
      '/api/auth/login/2fa',
      {
        method: 'POST',
        body: {
          challenge_token: login2fa.data.challenge_token,
          code: generateTotpCode(setup.data.secret, nowMs),
        },
      }
    );
    expect(ok2fa.status).toBe(200);
    expect(ok2fa.data.used_recovery_code).toBe(false);
    expect(ok2fa.cookie).toContain('ledger_session=');

    // Backup recovery code also completes a 2FA challenge
    const login2faRec = await reqJson<{ challenge_token: string }>('/api/auth/login', {
      method: 'POST',
      body: { username: 'pillar_a', password: 'StrongPasswordA1!' },
    });
    const okRec = await reqJson<{ used_recovery_code: boolean; user: { remaining_recovery_codes: number } }>(
      '/api/auth/login/2fa',
      {
        method: 'POST',
        body: {
          challenge_token: login2faRec.data.challenge_token,
          code: recoveryCodesA[0],
        },
      }
    );
    expect(okRec.status).toBe(200);
    expect(okRec.data.used_recovery_code).toBe(true);
    expect(okRec.data.user.remaining_recovery_codes).toBe(7);

    // Disable 2FA cleanly
    const disabled = await reqJson<{ user: { totp_enabled: boolean } }>('/api/auth/2fa/disable', {
      method: 'POST',
      cookie: cookieA,
      body: {
        password: 'StrongPasswordA1!',
        code: generateTotpCode(setup.data.secret, nowMs + 30_000),
      },
    });
    expect(disabled.status).toBe(200);
    expect(disabled.data.user.totp_enabled).toBe(false);
    if (disabled.cookie) cookieA = disabled.cookie;

    // Check In-App Audit Log contains all key security events
    const logs = await reqJson<{ items: Array<{ event_type: string }> }>('/api/auth/audit-logs', {
      cookie: cookieA,
    });
    expect(logs.status).toBe(200);
    const types = new Set(logs.data.items.map((l) => l.event_type));
    expect(types.has('signup')).toBe(true);
    expect(types.has('login_success')).toBe(true);
    expect(types.has('session_revoked')).toBe(true);
    expect(types.has('totp_enabled')).toBe(true);
    expect(types.has('login_2fa_failed')).toBe(true);
    expect(types.has('totp_disabled')).toBe(true);
  });

  it('Strict Cross-User Isolation: User B cannot view, mutate, download, or delete any of User A new pillar resources', async () => {
    // Recurring rule isolation
    expect(
      (await reqJson(`/api/recurring/${recurringRuleIdA}`, { method: 'DELETE', cookie: cookieB }))
        .status
    ).toBe(404);

    // Goals isolation
    expect(
      (
        await reqJson(`/api/goals/${goalIdA}/contribute`, {
          method: 'POST',
          cookie: cookieB,
          body: { delta_minor: 1000 },
        })
      ).status
    ).toBe(404);
    expect(
      (await reqJson(`/api/goals/${goalIdA}`, { method: 'DELETE', cookie: cookieB })).status
    ).toBe(404);
    // User B cannot link User A's account to User B's goal
    expect(
      (
        await reqJson('/api/goals', {
          method: 'POST',
          cookie: cookieB,
          body: { name: 'Stolen Link', target_minor: 10_000, linked_account_id: savingsA },
        })
      ).status
    ).toBe(404);

    // FX snapshot isolation
    expect(
      (await reqJson(`/api/fx/${fxRateIdA}`, { method: 'DELETE', cookie: cookieB })).status
    ).toBe(404);

    // Receipts isolation (list, upload, download file, delete)
    expect(
      (await reqJson(`/api/receipts/transaction/${txIdA}`, { cookie: cookieB })).status
    ).toBe(404);
    const dlB = await fetch(`${baseUrl}/api/receipts/${receiptIdA}/file`, {
      headers: { Cookie: cookieB },
    });
    expect(dlB.status).toBe(404);
    expect(
      (await reqJson(`/api/receipts/${receiptIdA}`, { method: 'DELETE', cookie: cookieB })).status
    ).toBe(404);

    // Categorization rule isolation
    expect(
      (await reqJson(`/api/rules/${ruleIdA}`, { method: 'DELETE', cookie: cookieB })).status
    ).toBe(404);

    // Bulk edit & reconciliation isolation
    expect(
      (
        await reqJson('/api/transactions/bulk', {
          method: 'POST',
          cookie: cookieB,
          body: { ids: [txIdA], action: 'delete' },
        })
      ).status
    ).toBe(404);
    expect(
      (
        await reqJson('/api/transactions/reconcile', {
          method: 'POST',
          cookie: cookieB,
          body: {
            account_id: savingsA,
            statement_date: '2026-12-31',
            statement_balance_minor: 0,
            transaction_ids: [],
          },
        })
      ).status
    ).toBe(404);

    // Active sessions isolation: User B cannot revoke User A's session
    const sessionsA = await reqJson<{ items: Array<{ id: string }> }>('/api/auth/sessions', {
      cookie: cookieA,
    });
    const activeA = sessionsA.data.items[0]!.id;
    expect(
      (await reqJson(`/api/auth/sessions/${activeA}`, { method: 'DELETE', cookie: cookieB }))
        .status
    ).toBe(404);

    // Audit log isolation: User B sees only their own events (zero totp_enabled from A)
    const logsB = await reqJson<{ items: Array<{ event_type: string }> }>('/api/auth/audit-logs', {
      cookie: cookieB,
    });
    expect(logsB.data.items.some((l) => l.event_type === 'totp_enabled')).toBe(false);
  });
});
