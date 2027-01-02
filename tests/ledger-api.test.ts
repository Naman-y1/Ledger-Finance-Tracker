import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createApp } from '../server/app.js';
import { seedSampleDataForUser } from '../server/db/seed.js';
import { getCurrentMonth, getMonthBounds, shiftMonth } from '../shared/dates.js';
import { createTestDb, type TestDbHandle } from './helpers/createTestDb.js';

let handle: TestDbHandle;
let server: Server;
let baseUrl: string;
let sessionCookie = '';
let checkingId = '';
let cardId = '';
let savingsId = '';
let groceriesCatId = '';
let shoppingCatId = '';
let entertainmentCatId = '';
let transportCatId = '';

function extractCookie(res: Response): string {
  const raw = res.headers.get('set-cookie') ?? '';
  return raw.split(';')[0] ?? '';
}

async function apiJson<T>(
  path: string,
  init?: RequestInit,
  cookie: string = sessionCookie
): Promise<{ status: number; data: T; headers: Headers }> {
  const res = await fetch(`${baseUrl}${path}`, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(cookie ? { Cookie: cookie } : {}),
      ...(init?.headers ?? {}),
    },
  });
  const data = (await res.json()) as T;
  return { status: res.status, data, headers: res.headers };
}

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

  // Sign up a user and explicitly seed sample data anchored to 2026-12-27
  const signupRes = await fetch(`${baseUrl}/api/auth/signup`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      username: 'ledger_tester',
      email: 'ledger_tester@example.com',
      password: 'Password123!',
      currency: 'NPR',
    }),
  });
  expect(signupRes.status).toBe(201);
  sessionCookie = extractCookie(signupRes);
  const signupBody = (await signupRes.json()) as { user: { id: string } };

  await seedSampleDataForUser(handle.db, signupBody.user.id, new Date('2026-12-27T12:00:00'));

  const accountsRes = await apiJson<{ items: Array<{ id: string; name: string }> }>('/api/accounts');
  checkingId = accountsRes.data.items.find((a) => a.name === 'Main Checking')!.id;
  cardId = accountsRes.data.items.find((a) => a.name === 'Everyday Cashback Card')!.id;
  savingsId = accountsRes.data.items.find((a) => a.name === 'High-Yield Savings')!.id;

  const catsRes = await apiJson<{ items: Array<{ id: string; name: string }> }>('/api/categories');
  groceriesCatId = catsRes.data.items.find((c) => c.name === 'Groceries')!.id;
  shoppingCatId = catsRes.data.items.find((c) => c.name === 'Shopping')!.id;
  entertainmentCatId = catsRes.data.items.find((c) => c.name === 'Entertainment')!.id;
  transportCatId = catsRes.data.items.find((c) => c.name === 'Transport')!.id;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await handle.cleanup();
});

describe('Full-stack Finance Tracker API & ledger integrity', () => {
  it('defaults currency to NPR and allows switching currency via /api/settings', async () => {
    const settingsInitial = await apiJson<{ currency: string }>('/api/settings');
    expect(settingsInitial.status).toBe(200);
    expect(settingsInitial.data.currency).toBe('NPR');

    const accInitial = await apiJson<{ items: Array<{ currency: string }> }>('/api/accounts');
    expect(accInitial.data.items.every((a) => a.currency === 'NPR')).toBe(true);

    const dashInitial = await apiJson<{ currency: string }>('/api/dashboard?month=2026-12');
    expect(dashInitial.data.currency).toBe('NPR');

    const updated = await apiJson<{ currency: string }>('/api/settings', {
      method: 'PATCH',
      body: JSON.stringify({ currency: 'USD', applyToAccounts: true }),
    });
    expect(updated.status).toBe(200);
    expect(updated.data.currency).toBe('USD');

    const accAfter = await apiJson<{ items: Array<{ currency: string }> }>('/api/accounts');
    expect(accAfter.data.items.every((a) => a.currency === 'USD')).toBe(true);

    const dashAfter = await apiJson<{ currency: string }>('/api/dashboard?month=2026-12');
    expect(dashAfter.data.currency).toBe('USD');

    await apiJson('/api/settings', {
      method: 'PATCH',
      body: JSON.stringify({ currency: 'NPR', applyToAccounts: true }),
    });
  });

  it('has 3 accounts, 10 categories, budgets, and 25+ transactions across last 2 months when opt-in sample data is loaded', async () => {
    const accountsRes = await apiJson<{ items: Array<{ id: string }> }>('/api/accounts');
    expect(accountsRes.status).toBe(200);
    expect(accountsRes.data.items).toHaveLength(3);

    const catsRes = await apiJson<{ items: Array<{ id: string }> }>('/api/categories');
    expect(catsRes.status).toBe(200);
    expect(catsRes.data.items).toHaveLength(10);

    const prevMonth = shiftMonth('2026-12', -1);
    const { start } = getMonthBounds(prevMonth);
    const { end } = getMonthBounds('2026-12');
    const txRes = await apiJson<{ total: number }>(
      `/api/transactions?from=${start}&to=${end}&pageSize=100`
    );
    expect(txRes.data.total).toBeGreaterThanOrEqual(25);
  });

  it('enforces validation rules (amount > 0, valid date, From != To on transfers)', async () => {
    const zeroAmt = await apiJson<{ error: string }>('/api/transactions', {
      method: 'POST',
      body: JSON.stringify({
        type: 'expense',
        account_id: checkingId,
        amount_minor: 0,
        date: '2026-12-10',
        merchant: 'Invalid Zero',
        note: '',
      }),
    });
    expect(zeroAmt.status).toBe(400);

    const badDate = await apiJson<{ error: string }>('/api/transactions', {
      method: 'POST',
      body: JSON.stringify({
        type: 'expense',
        account_id: checkingId,
        amount_minor: 1500,
        date: '2026-02-30',
        merchant: 'Bad Date',
        note: '',
      }),
    });
    expect(badDate.status).toBe(400);

    const sameAccountTransfer = await apiJson<{ error: string }>('/api/transactions', {
      method: 'POST',
      body: JSON.stringify({
        type: 'transfer',
        account_id: checkingId,
        to_account_id: checkingId,
        amount_minor: 10000,
        date: '2026-12-10',
        merchant: 'Self transfer',
        note: '',
      }),
    });
    expect(sameAccountTransfer.status).toBe(400);
  });

  it('handles paired transfers atomically and excludes them from income/expense totals', async () => {
    const dashBefore = await apiJson<{
      kpis: {
        total_net_balance_minor: number;
        monthly_income_minor: number;
        monthly_expense_minor: number;
      };
    }>('/api/dashboard?month=2026-12');

    const accBefore = await apiJson<{
      items: Array<{ id: string; live_balance_minor: number }>;
    }>('/api/accounts');
    const checkingBefore = accBefore.data.items.find((a) => a.id === checkingId)!.live_balance_minor;
    const savingsBefore = accBefore.data.items.find((a) => a.id === savingsId)!.live_balance_minor;

    const created = await apiJson<{
      transaction: { id: string; transfer_group_id: string };
      linked: { id: string; transfer_group_id: string };
    }>('/api/transactions', {
      method: 'POST',
      body: JSON.stringify({
        type: 'transfer',
        account_id: checkingId,
        to_account_id: savingsId,
        amount_minor: 50000,
        date: '2026-12-20',
        merchant: 'Test transfer',
        note: '',
      }),
    });
    expect(created.status).toBe(201);
    expect(created.data.transaction.transfer_group_id).toBeTruthy();
    expect(created.data.transaction.transfer_group_id).toBe(created.data.linked.transfer_group_id);

    const accAfter = await apiJson<{
      items: Array<{ id: string; live_balance_minor: number }>;
    }>('/api/accounts');
    expect(accAfter.data.items.find((a) => a.id === checkingId)!.live_balance_minor).toBe(
      checkingBefore - 50000
    );
    expect(accAfter.data.items.find((a) => a.id === savingsId)!.live_balance_minor).toBe(
      savingsBefore + 50000
    );

    const dashAfter = await apiJson<{
      kpis: {
        total_net_balance_minor: number;
        monthly_income_minor: number;
        monthly_expense_minor: number;
      };
    }>('/api/dashboard?month=2026-12');
    expect(dashAfter.data.kpis.total_net_balance_minor).toBe(
      dashBefore.data.kpis.total_net_balance_minor
    );
    expect(dashAfter.data.kpis.monthly_income_minor).toBe(
      dashBefore.data.kpis.monthly_income_minor
    );
    expect(dashAfter.data.kpis.monthly_expense_minor).toBe(
      dashBefore.data.kpis.monthly_expense_minor
    );

    const delRes = await apiJson<{ deleted: boolean; deleted_count: number }>(
      `/api/transactions/${created.data.transaction.id}`,
      { method: 'DELETE' }
    );
    expect(delRes.status).toBe(200);
    expect(delRes.data.deleted_count).toBe(2);

    const accRestored = await apiJson<{
      items: Array<{ id: string; live_balance_minor: number }>;
    }>('/api/accounts');
    expect(accRestored.data.items.find((a) => a.id === checkingId)!.live_balance_minor).toBe(
      checkingBefore
    );
    expect(accRestored.data.items.find((a) => a.id === savingsId)!.live_balance_minor).toBe(
      savingsBefore
    );
  });

  it('computes budgets, rollover surplus, refunds, and status thresholds accurately', async () => {
    const budgetsRes = await apiJson<{
      items: Array<{
        category_id: string;
        limit_minor: number;
        rollover_enabled: boolean;
        rollover_minor: number;
        effective_limit_minor: number;
        spent_minor: number;
        status: string;
      }>;
    }>('/api/budgets?month=2026-12');

    expect(budgetsRes.status).toBe(200);
    const groceries = budgetsRes.data.items.find((i) => i.category_id === groceriesCatId)!;
    expect(groceries.rollover_enabled).toBe(true);
    expect(groceries.rollover_minor).toBe(9200);
    expect(groceries.effective_limit_minor).toBe(55000 + 9200);

    const shopping = budgetsRes.data.items.find((i) => i.category_id === shoppingCatId)!;
    expect(shopping.spent_minor).toBe(24949);
    expect(shopping.status).toBe('over');

    const entertainment = budgetsRes.data.items.find((i) => i.category_id === entertainmentCatId)!;
    expect(entertainment.spent_minor).toBe(12599);
    expect(entertainment.status).toBe('warning');
  });

  it('handles month-boundary dates strictly without timezone drift', async () => {
    const created = await apiJson<{ transaction: { id: string } }>('/api/transactions', {
      method: 'POST',
      body: JSON.stringify({
        type: 'expense',
        account_id: checkingId,
        category_id: transportCatId,
        amount_minor: 3333,
        date: '2026-11-30',
        merchant: 'Boundary Taxi',
        note: 'Last day of November',
      }),
    });
    expect(created.status).toBe(201);

    const decTx = await apiJson<{ items: Array<{ id: string }> }>(
      '/api/transactions?from=2026-12-01&to=2026-12-31&search=Boundary%20Taxi'
    );
    expect(decTx.data.items).toHaveLength(0);

    const novTx = await apiJson<{ items: Array<{ id: string }> }>(
      '/api/transactions?from=2026-11-01&to=2026-11-30&search=Boundary%20Taxi'
    );
    expect(novTx.data.items).toHaveLength(1);

    await apiJson(`/api/transactions/${created.data.transaction.id}`, { method: 'DELETE' });
  });

  it('safely deletes a category with existing transactions (reassign and uncategorize)', async () => {
    const catA = await apiJson<{ id: string }>('/api/categories', {
      method: 'POST',
      body: JSON.stringify({ name: 'Temp Cat A', type: 'expense', color: '#334155', icon: 'tag' }),
    });
    const catB = await apiJson<{ id: string }>('/api/categories', {
      method: 'POST',
      body: JSON.stringify({ name: 'Temp Cat B', type: 'expense', color: '#2563eb', icon: 'tag' }),
    });
    const tx = await apiJson<{ transaction: { id: string } }>('/api/transactions', {
      method: 'POST',
      body: JSON.stringify({
        type: 'expense',
        account_id: checkingId,
        category_id: catA.data.id,
        amount_minor: 2500,
        date: '2026-12-15',
        merchant: 'Cat Migration Merchant',
        note: '',
      }),
    });

    const delA = await apiJson<{ deleted: boolean; affected_transactions: number }>(
      `/api/categories/${catA.data.id}?mode=reassign&targetCategoryId=${catB.data.id}`,
      { method: 'DELETE' }
    );
    expect(delA.status).toBe(200);
    expect(delA.data.affected_transactions).toBe(1);

    const delB = await apiJson<{ deleted: boolean; affected_transactions: number }>(
      `/api/categories/${catB.data.id}?mode=uncategorize`,
      { method: 'DELETE' }
    );
    expect(delB.status).toBe(200);
    expect(delB.data.affected_transactions).toBe(1);

    const checkTx = await apiJson<{ items: Array<{ id: string; category_id: string | null }> }>(
      '/api/transactions?search=Cat%20Migration%20Merchant'
    );
    expect(checkTx.data.items).toHaveLength(1);
    expect(checkTx.data.items[0].category_id).toBeNull();

    await apiJson(`/api/transactions/${tx.data.transaction.id}`, { method: 'DELETE' });
  });

  it('runs CSV preview deduplication, category suggestion, commit, and batch undo', async () => {
    const preview = await apiJson<{
      rows: Array<{
        is_duplicate: boolean;
        selected: boolean;
        suggested_category_id: string | null;
        amount_minor: number | null;
        date: string | null;
        merchant: string;
        type: 'income' | 'expense';
        is_refund: boolean;
        note: string;
        error: string | null;
      }>;
      summary: { total: number; valid: number; duplicates: number; errors: number };
    }>('/api/imports/preview', {
      method: 'POST',
      body: JSON.stringify({
        account_id: cardId,
        headers: ['Date', 'Description', 'Amount', 'Memo'],
        rows: [
          ['2026-12-03', "Trader Joe's", '-142.85', 'Duplicate test'],
          ['2026-12-19', "Trader Joe's", '(54.25)', 'New groceries'],
          ['not-a-date', 'Broken Row', 'abc', ''],
        ],
        mapping: {
          dateColumn: 'Date',
          merchantColumn: 'Description',
          amountMode: 'single',
          amountColumn: 'Amount',
          noteColumn: 'Memo',
          dateFormat: 'auto',
          signConvention: 'negative_expense',
        },
      }),
    });

    expect(preview.status).toBe(200);
    expect(preview.data.summary.duplicates).toBe(1);
    expect(preview.data.summary.errors).toBe(1);
    expect(preview.data.rows[0].is_duplicate).toBe(true);
    expect(preview.data.rows[0].selected).toBe(false);
    expect(preview.data.rows[1].is_duplicate).toBe(false);
    expect(preview.data.rows[1].amount_minor).toBe(5425);
    expect(preview.data.rows[1].suggested_category_id).toBe(groceriesCatId);
    expect(preview.data.rows[2].error).toBeTruthy();

    const validRow = preview.data.rows[1];
    const commit = await apiJson<{
      batch: { id: string };
      imported: number;
    }>('/api/imports/commit', {
      method: 'POST',
      body: JSON.stringify({
        account_id: cardId,
        filename: 'test-statement.csv',
        rows: [
          {
            date: validRow.date!,
            merchant: validRow.merchant,
            note: validRow.note,
            type: validRow.type,
            is_refund: validRow.is_refund,
            amount_minor: validRow.amount_minor!,
            category_id: validRow.suggested_category_id,
          },
        ],
        skipped_count: 1,
        error_count: 1,
      }),
    });

    expect(commit.status).toBe(201);
    expect(commit.data.imported).toBe(1);

    const undo = await apiJson<{ undone: boolean; deleted_transactions: number }>(
      `/api/imports/batches/${commit.data.batch.id}`,
      { method: 'DELETE' }
    );
    expect(undo.status).toBe(200);
    expect(undo.data.deleted_transactions).toBe(1);

    const reports = await apiJson<{
      six_month_series: Array<{ month: string }>;
      top_merchants: Array<{ merchant: string }>;
      category_comparison: Array<{ category_name: string }>;
    }>(`/api/reports?month=${getCurrentMonth(new Date('2026-12-27T12:00:00'))}`);
    expect(reports.status).toBe(200);
    expect(reports.data.six_month_series).toHaveLength(6);
    expect(reports.data.top_merchants.length).toBeGreaterThan(0);
    expect(reports.data.category_comparison.length).toBeGreaterThan(0);
  });
});
