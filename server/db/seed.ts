import crypto from 'node:crypto';
import type { DB } from './database.js';
import { dateInMonth, daysInMonth, getCurrentMonth, shiftMonth } from '../../shared/dates.js';

export const DEFAULT_CATEGORIES = [
  { key: 'salary', name: 'Salary', type: 'income', color: '#15803d', icon: 'briefcase' },
  { key: 'freelance', name: 'Freelance', type: 'income', color: '#0f766e', icon: 'laptop' },
  { key: 'housing', name: 'Housing', type: 'expense', color: '#334155', icon: 'home' },
  { key: 'groceries', name: 'Groceries', type: 'expense', color: '#2563eb', icon: 'shopping-cart' },
  { key: 'dining', name: 'Dining', type: 'expense', color: '#d97706', icon: 'utensils' },
  { key: 'transport', name: 'Transport', type: 'expense', color: '#0891b2', icon: 'car' },
  { key: 'utilities', name: 'Utilities', type: 'expense', color: '#6366f1', icon: 'zap' },
  { key: 'entertainment', name: 'Entertainment', type: 'expense', color: '#db2777', icon: 'film' },
  { key: 'shopping', name: 'Shopping', type: 'expense', color: '#ea580c', icon: 'shopping-bag' },
  { key: 'healthcare', name: 'Healthcare', type: 'expense', color: '#dc2626', icon: 'heart-pulse' },
] as const;

/**
 * Seeds default categories for a newly registered user.
 * Does NOT create sample accounts, transactions, or budgets.
 */
export async function seedDefaultCategoriesForUser(
  db: DB,
  userId: string
): Promise<Map<string, string>> {
  const existing = await db.query<{ id: string; name: string; type: string }>(
    'SELECT id, name, type FROM categories WHERE user_id = ?',
    [userId]
  );

  const byKey = new Map<string, string>();
  const existingMap = new Map(existing.map((c) => [`${c.type}|${c.name.toLowerCase()}`, c.id]));

  for (const cat of DEFAULT_CATEGORIES) {
    const existingId = existingMap.get(`${cat.type}|${cat.name.toLowerCase()}`);
    if (existingId) {
      byKey.set(cat.key, existingId);
    } else {
      const id = crypto.randomUUID();
      await db.execute(
        'INSERT INTO categories (id, user_id, name, type, color, icon) VALUES (?, ?, ?, ?, ?, ?)',
        [id, userId, cat.name, cat.type, cat.color, cat.icon]
      );
      byKey.set(cat.key, id);
    }
  }

  return byKey;
}

/**
 * Opt-in sample data generator strictly scoped to a single authenticated user.
 * Only called when a user explicitly asks to load sample data.
 */
export async function seedSampleDataForUser(
  db: DB,
  userId: string,
  now: Date = new Date()
): Promise<{ accountsCreated: number; transactionsCreated: number; budgetsCreated: number }> {
  const settingsRow = await db.queryOne<{ currency: string }>(
    'SELECT currency FROM user_settings WHERE user_id = ?',
    [userId]
  );
  const currency = settingsRow?.currency ?? 'NPR';

  const currentMonth = getCurrentMonth(now);
  const prevMonth = shiftMonth(currentMonth, -1);
  const m2 = shiftMonth(currentMonth, -2);
  const m3 = shiftMonth(currentMonth, -3);
  const m4 = shiftMonth(currentMonth, -4);
  const m5 = shiftMonth(currentMonth, -5);

  const todayDay = Math.max(1, now.getDate());
  const curDay = (desired: number) => dateInMonth(currentMonth, Math.min(desired, todayDay));
  const [prevYear, prevMonthNum] = prevMonth.split('-').map(Number);
  const prevLastDay = daysInMonth(prevYear, prevMonthNum);
  const createdAt = now.toISOString();

  let accountsCreated = 0;
  let transactionsCreated = 0;
  let budgetsCreated = 0;

  await db.withTransaction(async (tx) => {
    const catIds = await seedDefaultCategoriesForUser(tx, userId);
    const catId = (key: string) => catIds.get(key) ?? null;

    const accChecking = crypto.randomUUID();
    const accCard = crypto.randomUUID();
    const accSavings = crypto.randomUUID();

    await tx.execute(
      `INSERT INTO accounts (id, user_id, name, type, currency, initial_balance_minor, is_archived, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 0, ?)`,
      [accChecking, userId, 'Main Checking', 'bank', currency, 325000, createdAt]
    );
    await tx.execute(
      `INSERT INTO accounts (id, user_id, name, type, currency, initial_balance_minor, is_archived, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 0, ?)`,
      [accCard, userId, 'Everyday Cashback Card', 'card', currency, -42000, createdAt]
    );
    await tx.execute(
      `INSERT INTO accounts (id, user_id, name, type, currency, initial_balance_minor, is_archived, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 0, ?)`,
      [accSavings, userId, 'High-Yield Savings', 'savings', currency, 1250000, createdAt]
    );
    accountsCreated = 3;

    const budgetDefinitions = [
      { key: 'housing', limit: 210000, rollover: 0 },
      { key: 'groceries', limit: 55000, rollover: 1 },
      { key: 'dining', limit: 26000, rollover: 1 },
      { key: 'transport', limit: 18000, rollover: 0 },
      { key: 'utilities', limit: 22000, rollover: 0 },
      { key: 'entertainment', limit: 14000, rollover: 0 },
      { key: 'shopping', limit: 20000, rollover: 0 },
      { key: 'healthcare', limit: 15000, rollover: 0 },
    ];

    for (const b of budgetDefinitions) {
      const cid = catId(b.key);
      if (!cid) continue;
      for (const m of [prevMonth, currentMonth]) {
        await tx.execute(
          `INSERT INTO budgets (id, user_id, category_id, month, limit_minor, rollover_enabled)
           VALUES (?, ?, ?, ?, ?, ?)
           ON DUPLICATE KEY UPDATE
             limit_minor = VALUES(limit_minor),
             rollover_enabled = VALUES(rollover_enabled)`,
          [crypto.randomUUID(), userId, cid, m, b.limit, b.rollover]
        );
        budgetsCreated += 1;
      }
    }

    const addTx = async (
      accountId: string,
      categoryKey: string | null,
      type: 'income' | 'expense',
      amountMinor: number,
      date: string,
      merchant: string,
      note = '',
      isRefund = false
    ) => {
      await tx.execute(
        `INSERT INTO transactions (
          id, user_id, account_id, category_id, type, amount_minor, date, merchant, note,
          transfer_group_id, transfer_direction, is_refund, import_batch_id, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, NULL, ?)`,
        [
          crypto.randomUUID(),
          userId,
          accountId,
          categoryKey ? catId(categoryKey) : null,
          type,
          amountMinor,
          date,
          merchant,
          note,
          isRefund ? 1 : 0,
          createdAt,
        ]
      );
      transactionsCreated += 1;
    };

    const addTransfer = async (
      fromId: string,
      toId: string,
      amountMinor: number,
      date: string,
      merchant: string,
      note = ''
    ) => {
      const groupId = crypto.randomUUID();
      await tx.execute(
        `INSERT INTO transactions (
          id, user_id, account_id, category_id, type, amount_minor, date, merchant, note,
          transfer_group_id, transfer_direction, is_refund, import_batch_id, created_at
        ) VALUES (?, ?, ?, NULL, 'transfer', ?, ?, ?, ?, ?, 'out', 0, NULL, ?)`,
        [crypto.randomUUID(), userId, fromId, amountMinor, date, merchant, note, groupId, createdAt]
      );
      await tx.execute(
        `INSERT INTO transactions (
          id, user_id, account_id, category_id, type, amount_minor, date, merchant, note,
          transfer_group_id, transfer_direction, is_refund, import_batch_id, created_at
        ) VALUES (?, ?, ?, NULL, 'transfer', ?, ?, ?, ?, ?, 'in', 0, NULL, ?)`,
        [crypto.randomUUID(), userId, toId, amountMinor, date, merchant, note, groupId, createdAt]
      );
      transactionsCreated += 2;
    };

    // Current month
    await addTx(accChecking, 'salary', 'income', 310000, curDay(1), 'Northstar Payroll', 'Biweekly salary deposit');
    await addTx(accChecking, 'housing', 'expense', 165000, curDay(1), 'Oakridge Apartments', 'Monthly rent');
    await addTx(accCard, 'groceries', 'expense', 14285, curDay(3), "Trader Joe's", 'Weekly groceries');
    await addTx(accCard, 'dining', 'expense', 1840, curDay(4), 'Blue Bottle Coffee', 'Morning coffee & pastry');
    await addTx(accChecking, 'utilities', 'expense', 9450, curDay(5), 'City Power & Light', 'Electric bill');
    await addTx(accCard, 'transport', 'expense', 5200, curDay(6), 'Shell Station', 'Fuel refill');
    await addTx(accCard, 'shopping', 'expense', 16499, curDay(8), 'Uniqlo', 'Winter coat & knitwear');
    await addTx(accCard, 'entertainment', 'expense', 6400, curDay(10), 'Alamo Drafthouse', 'Movie night tickets');
    await addTx(accCard, 'groceries', 'expense', 16840, curDay(11), 'Whole Foods Market', 'Produce & pantry restock');
    await addTx(accChecking, 'freelance', 'income', 95000, curDay(12), 'Studio Meridian', 'Design systems audit invoice');
    await addTx(accCard, 'dining', 'expense', 8450, curDay(14), 'Osteria Mozza', 'Dinner with friends');
    await addTx(accChecking, 'salary', 'income', 310000, curDay(15), 'Northstar Payroll', 'Biweekly salary deposit');
    await addTransfer(accChecking, accSavings, 75000, curDay(16), 'Monthly savings transfer', 'Automated reserve deposit');
    await addTx(accCard, 'utilities', 'expense', 7999, curDay(17), 'Sonic Fiber', 'Home gigabit internet');
    await addTx(accCard, 'shopping', 'expense', 12950, curDay(18), 'REI Co-op', 'Running shoes');
    await addTx(accCard, 'shopping', 'expense', 4500, curDay(20), 'Uniqlo', 'Returned sweater refund', true);
    await addTx(accCard, 'entertainment', 'expense', 6199, curDay(21), 'Spotify & NYT Bundle', 'Monthly media subscriptions');
    await addTx(accCard, 'groceries', 'expense', 13620, curDay(22), "Trader Joe's", 'Mid-week groceries');
    await addTx(accCard, 'transport', 'expense', 4650, curDay(23), 'Metro Transit', 'Commuter pass top-up');
    await addTx(accCard, 'dining', 'expense', 6825, curDay(24), 'Sweetgreen', 'Workday lunches');
    await addTx(accCard, 'healthcare', 'expense', 5500, curDay(25), 'CVS Pharmacy', 'Prescription & vitamins');
    await addTransfer(accChecking, accCard, 85000, curDay(26), 'Credit card statement payment', 'Partial balance payment');

    // Previous month
    await addTx(accChecking, 'salary', 'income', 310000, dateInMonth(prevMonth, 1), 'Northstar Payroll', 'Biweekly salary deposit');
    await addTx(accChecking, 'housing', 'expense', 165000, dateInMonth(prevMonth, 1), 'Oakridge Apartments', 'Monthly rent');
    await addTx(accCard, 'groceries', 'expense', 15430, dateInMonth(prevMonth, 4), "Trader Joe's", 'Weekly groceries');
    await addTx(accChecking, 'utilities', 'expense', 10240, dateInMonth(prevMonth, 6), 'City Power & Light', 'Electric bill');
    await addTx(accCard, 'dining', 'expense', 7250, dateInMonth(prevMonth, 8), 'Tartine Bakery', 'Weekend brunch');
    await addTx(accCard, 'transport', 'expense', 5890, dateInMonth(prevMonth, 10), 'Shell Station', 'Fuel refill');
    await addTx(accCard, 'entertainment', 'expense', 5500, dateInMonth(prevMonth, 12), 'Spotify & NYT Bundle', 'Monthly subscriptions');
    await addTx(accCard, 'groceries', 'expense', 16120, dateInMonth(prevMonth, 14), 'Whole Foods Market', 'Groceries');
    await addTx(accChecking, 'salary', 'income', 310000, dateInMonth(prevMonth, 15), 'Northstar Payroll', 'Biweekly salary deposit');
    await addTransfer(accChecking, accSavings, 65000, dateInMonth(prevMonth, 16), 'Monthly savings transfer', 'Reserve transfer');
    await addTx(accCard, 'utilities', 'expense', 7999, dateInMonth(prevMonth, 17), 'Sonic Fiber', 'Home internet');
    await addTx(accCard, 'shopping', 'expense', 14800, dateInMonth(prevMonth, 19), 'Apple Store', 'USB-C hub & cables');
    await addTx(accChecking, 'freelance', 'income', 65000, dateInMonth(prevMonth, 21), 'Kestrel Labs', 'Landing page consultation');
    await addTx(accCard, 'dining', 'expense', 9180, dateInMonth(prevMonth, 23), 'Nopa Restaurant', 'Anniversary dinner');
    await addTx(accCard, 'groceries', 'expense', 14250, dateInMonth(prevMonth, 25), "Trader Joe's", 'End-of-month groceries');
    await addTx(accCard, 'healthcare', 'expense', 8500, dateInMonth(prevMonth, 27), 'One Medical', 'Annual checkup copay');
    await addTx(accCard, 'transport', 'expense', 4400, dateInMonth(prevMonth, prevLastDay), 'Uber', 'Airport ride (month boundary)');

    // Earlier 4 months for 6-month charts
    const historicalMonths = [
      { month: m2, salary: 620000, freelance: 45000, housing: 165000, groceries: 49500, dining: 23000, utilities: 18500, other: 41000 },
      { month: m3, salary: 620000, freelance: 120000, housing: 165000, groceries: 53200, dining: 27500, utilities: 17900, other: 52000 },
      { month: m4, salary: 600000, freelance: 0, housing: 165000, groceries: 46800, dining: 19400, utilities: 19200, other: 34500 },
      { month: m5, salary: 600000, freelance: 80000, housing: 165000, groceries: 51000, dining: 24800, utilities: 18100, other: 46000 },
    ];

    for (const h of historicalMonths) {
      await addTx(accChecking, 'salary', 'income', h.salary, dateInMonth(h.month, 15), 'Northstar Payroll', 'Monthly net salary');
      if (h.freelance > 0) {
        await addTx(accChecking, 'freelance', 'income', h.freelance, dateInMonth(h.month, 20), 'Client Retainer', 'Freelance project');
      }
      await addTx(accChecking, 'housing', 'expense', h.housing, dateInMonth(h.month, 1), 'Oakridge Apartments', 'Monthly rent');
      await addTx(accCard, 'groceries', 'expense', h.groceries, dateInMonth(h.month, 12), "Trader Joe's", 'Monthly groceries');
      await addTx(accCard, 'dining', 'expense', h.dining, dateInMonth(h.month, 18), 'Local Restaurants', 'Monthly dining');
      await addTx(accChecking, 'utilities', 'expense', h.utilities, dateInMonth(h.month, 10), 'City Power & Fiber', 'Monthly utilities');
      await addTx(accCard, 'shopping', 'expense', h.other, dateInMonth(h.month, 22), 'Retail & Transport', 'General monthly spend');
    }
  });

  return { accountsCreated, transactionsCreated, budgetsCreated };
}
