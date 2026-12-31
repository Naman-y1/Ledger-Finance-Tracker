import crypto from 'node:crypto';
import type { DB } from '../db/database.js';
import type {
  CsvColumnMapping,
  CsvCommitResponse,
  CsvPreviewResponse,
  CsvPreviewRow,
  ImportBatch,
} from '../../shared/types.js';
import { parseFlexibleDate } from '../../shared/dates.js';
import { parseMoneyToMinor } from '../../shared/money.js';
import { evaluateRulesAgainstEntry, listCategorizationRules } from './rules.js';
import { deleteReceiptFilesForTransactions } from './receipts.js';

export function normalizeMerchant(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function tokenizeMerchant(normalized: string): string[] {
  return normalized
    .split(' ')
    .filter((tok) => tok.length >= 3 && !/^\d+$/.test(tok) && !STOP_WORDS.has(tok));
}

const STOP_WORDS = new Set([
  'the',
  'and',
  'inc',
  'llc',
  'ltd',
  'pos',
  'ach',
  'debit',
  'credit',
  'card',
  'purchase',
  'payment',
  'store',
  'online',
  'com',
  'www',
  'usa',
]);

const FALLBACK_KEYWORDS: Array<{ categoryName: string; keywords: string[] }> = [
  { categoryName: 'Groceries', keywords: ['trader', 'whole foods', 'kroger', 'safeway', 'aldi', 'costco', 'market', 'grocery', 'supermarket', 'bhatbhateni', 'salesberry'] },
  { categoryName: 'Dining', keywords: ['coffee', 'starbucks', 'cafe', 'restaurant', 'bakery', 'pizza', 'sushi', 'sweetgreen', 'chipotle', 'grill', 'bistro', 'diner', 'himalayan java', 'foodmandu'] },
  { categoryName: 'Transport', keywords: ['uber', 'lyft', 'pathao', 'indrive', 'shell', 'chevron', 'exxon', 'transit', 'metro', 'parking', 'airline', 'fuel', 'gas', 'petrol'] },
  { categoryName: 'Utilities', keywords: ['electric', 'power', 'water', 'fiber', 'internet', 'worldlink', 'vianet', 'ntc', 'ncell', 'nea', 'utility', 'energy'] },
  { categoryName: 'Housing', keywords: ['rent', 'apartments', 'mortgage', 'property', 'hoa'] },
  { categoryName: 'Entertainment', keywords: ['spotify', 'netflix', 'hulu', 'cinema', 'qfx', 'theater', 'drafthouse', 'concert', 'steam', 'nyt'] },
  { categoryName: 'Shopping', keywords: ['amazon', 'daraz', 'uniqlo', 'target', 'walmart', 'apple', 'nike', 'rei', 'ikea', 'best buy'] },
  { categoryName: 'Healthcare', keywords: ['pharmacy', 'cvs', 'walgreens', 'medical', 'clinic', 'dental', 'hospital', 'doctor', 'health'] },
  { categoryName: 'Salary', keywords: ['payroll', 'salary', 'direct deposit', 'employer'] },
  { categoryName: 'Freelance', keywords: ['invoice', 'client', 'consulting', 'retainer', 'stripe payout'] },
];

export async function previewCsvImport(
  db: DB,
  userId: string,
  accountId: string,
  headers: string[],
  rawRows: string[][],
  mapping: CsvColumnMapping
): Promise<CsvPreviewResponse> {
  const acc = await db.queryOne<{ id: string }>(
    'SELECT id FROM accounts WHERE id = ? AND user_id = ?',
    [accountId, userId]
  );
  if (!acc) {
    throw new Error('Selected target account does not exist');
  }

  const headerIndex = new Map<string, number>();
  headers.forEach((h, idx) => headerIndex.set(h, idx));

  const getCell = (row: string[], colName?: string): string => {
    if (!colName) return '';
    const idx = headerIndex.get(colName);
    if (idx === undefined || idx < 0 || idx >= row.length) return '';
    return (row[idx] ?? '').trim();
  };

  const [categories, existingRows, historyRows, userRules] = await Promise.all([
    db.query<{ id: string; name: string; type: 'income' | 'expense' }>(
      'SELECT id, name, type FROM categories WHERE user_id = ?',
      [userId]
    ),
    db.query<{ date: string; amount_minor: number; merchant: string }>(
      'SELECT date, amount_minor, merchant FROM transactions WHERE account_id = ? AND user_id = ?',
      [accountId, userId]
    ),
    db.query<{ merchant: string; category_id: string; type: 'income' | 'expense' }>(
      `SELECT merchant, category_id, type
       FROM transactions
       WHERE user_id = ? AND category_id IS NOT NULL AND type != 'transfer' AND TRIM(merchant) != ''`,
      [userId]
    ),
    listCategorizationRules(db, userId),
  ]);

  const categoryByLowerName = new Map(categories.map((c) => [c.name.toLowerCase(), c]));
  const categoryById = new Map(categories.map((c) => [c.id, c]));

  const existingDupKeys = new Set<string>();
  for (const ex of existingRows) {
    existingDupKeys.add(`${ex.date}|${Number(ex.amount_minor)}|${normalizeMerchant(ex.merchant)}`);
  }

  const exactVotes = new Map<string, Map<string, number>>();
  const tokenVotes = new Map<string, Map<string, number>>();

  for (const h of historyRows) {
    const norm = normalizeMerchant(h.merchant);
    if (!norm) continue;
    const key = `${h.type}|${norm}`;
    let votes = exactVotes.get(key);
    if (!votes) {
      votes = new Map();
      exactVotes.set(key, votes);
    }
    votes.set(h.category_id, (votes.get(h.category_id) ?? 0) + 1);

    for (const tok of tokenizeMerchant(norm)) {
      const tKey = `${h.type}|${tok}`;
      let tVotes = tokenVotes.get(tKey);
      if (!tVotes) {
        tVotes = new Map();
        tokenVotes.set(tKey, tVotes);
      }
      tVotes.set(h.category_id, (tVotes.get(h.category_id) ?? 0) + 1);
    }
  }

  const pickTopVote = (votes?: Map<string, number>): string | null => {
    if (!votes || votes.size === 0) return null;
    let bestId: string | null = null;
    let bestCount = 0;
    for (const [cid, count] of votes.entries()) {
      if (count > bestCount && categoryById.has(cid)) {
        bestCount = count;
        bestId = cid;
      }
    }
    return bestId;
  };

  const suggestCategoryAndTags = (
    merchant: string,
    note: string,
    normalizedMerchant: string,
    txType: 'income' | 'expense',
    csvCategoryRaw: string
  ): { id: string | null; tags: string[]; reason: string | null } => {
    // 1. Explicit user auto-categorization rule (highest automated priority)
    const ruleHit = evaluateRulesAgainstEntry(userRules, { merchant, note, type: txType });
    const ruleTags = ruleHit?.tag ? [ruleHit.tag] : [];
    if (ruleHit?.category_id) {
      const cat = categoryById.get(ruleHit.category_id);
      if (cat && cat.type === txType) {
        return {
          id: cat.id,
          tags: ruleTags,
          reason: `Matched rule "${ruleHit.rule_name}"`,
        };
      }
    }

    // 2. Direct CSV Category column match
    if (csvCategoryRaw) {
      const matched = categoryByLowerName.get(csvCategoryRaw.toLowerCase());
      if (matched && matched.type === txType) {
        return { id: matched.id, tags: ruleTags, reason: 'Matched from CSV category column' };
      }
    }

    // 3. Exact merchant history
    const exactId = pickTopVote(exactVotes.get(`${txType}|${normalizedMerchant}`));
    if (exactId) {
      return { id: exactId, tags: ruleTags, reason: 'Matched past merchant history' };
    }

    // 4. Token keyword history
    const combinedScores = new Map<string, number>();
    for (const tok of tokenizeMerchant(normalizedMerchant)) {
      const tVotes = tokenVotes.get(`${txType}|${tok}`);
      if (!tVotes) continue;
      for (const [cid, count] of tVotes.entries()) {
        combinedScores.set(cid, (combinedScores.get(cid) ?? 0) + count);
      }
    }
    const tokenId = pickTopVote(combinedScores);
    if (tokenId) {
      return { id: tokenId, tags: ruleTags, reason: 'Matched merchant keyword from history' };
    }

    // 5. Built-in merchant keywords
    const lowerRaw = merchant.toLowerCase();
    for (const rule of FALLBACK_KEYWORDS) {
      const cat = categoryByLowerName.get(rule.categoryName.toLowerCase());
      if (!cat || cat.type !== txType) continue;
      if (rule.keywords.some((kw) => lowerRaw.includes(kw))) {
        return { id: cat.id, tags: ruleTags, reason: 'Suggested by merchant keyword' };
      }
    }

    return {
      id: null,
      tags: ruleTags,
      reason: ruleHit?.tag ? `Tagged by rule "${ruleHit.rule_name}"` : null,
    };
  };

  const seenInBatch = new Set<string>();
  const previewRows: CsvPreviewRow[] = [];
  let validCount = 0;
  let duplicateCount = 0;
  let errorCount = 0;

  for (let i = 0; i < rawRows.length; i++) {
    const row = rawRows[i];
    if (row.every((c) => !c || !c.trim())) continue;

    const rawDate = getCell(row, mapping.dateColumn);
    const rawMerchant = getCell(row, mapping.merchantColumn);
    const rawCategory = getCell(row, mapping.categoryColumn);
    const rawNote = getCell(row, mapping.noteColumn);

    const parsedDate = parseFlexibleDate(rawDate, mapping.dateFormat);
    const merchant = rawMerchant || 'Imported transaction';
    const normalizedMerchant = normalizeMerchant(merchant);

    let amount_minor: number | null = null;
    let type: 'income' | 'expense' = 'expense';
    let is_refund = false;
    let rawAmountDisplay = '';
    let error: string | null = null;

    if (!parsedDate) {
      error = `Invalid date "${rawDate || '(empty)'}"`;
    }

    if (mapping.amountMode === 'single') {
      rawAmountDisplay = getCell(row, mapping.amountColumn);
      const parsed = parseMoneyToMinor(rawAmountDisplay);
      if (!parsed || parsed.minor === 0) {
        error = error
          ? `${error}; invalid or zero amount`
          : `Invalid or zero amount "${rawAmountDisplay || '(empty)'}"`;
      } else {
        amount_minor = parsed.minor;
        if (mapping.signConvention === 'negative_expense') {
          type = parsed.isNegative ? 'expense' : 'income';
        } else {
          if (parsed.isNegative) {
            type = 'expense';
            is_refund = true;
          } else {
            type = 'expense';
          }
        }
      }
    } else {
      const rawDebit = getCell(row, mapping.debitColumn);
      const rawCredit = getCell(row, mapping.creditColumn);
      rawAmountDisplay = rawDebit ? `-${rawDebit}` : rawCredit ? `+${rawCredit}` : '';

      const debitParsed = rawDebit ? parseMoneyToMinor(rawDebit) : null;
      const creditParsed = rawCredit ? parseMoneyToMinor(rawCredit) : null;

      const debitMinor = debitParsed && debitParsed.minor > 0 ? debitParsed.minor : 0;
      const creditMinor = creditParsed && creditParsed.minor > 0 ? creditParsed.minor : 0;

      if (debitMinor > 0 && creditMinor > 0) {
        error = error
          ? `${error}; both debit and credit populated`
          : 'Row has both Debit and Credit amounts';
      } else if (debitMinor > 0) {
        amount_minor = debitMinor;
        type = 'expense';
      } else if (creditMinor > 0) {
        amount_minor = creditMinor;
        type = 'income';
      } else {
        error = error
          ? `${error}; missing debit/credit amount`
          : 'Missing or zero Debit/Credit amount';
      }
    }

    let is_duplicate = false;
    let duplicate_reason: string | null = null;
    if (!error && parsedDate && amount_minor !== null) {
      const dupKey = `${parsedDate}|${amount_minor}|${normalizedMerchant}`;
      if (existingDupKeys.has(dupKey)) {
        is_duplicate = true;
        duplicate_reason = 'Matches existing transaction in account';
      } else if (seenInBatch.has(dupKey)) {
        is_duplicate = true;
        duplicate_reason = 'Duplicate row within CSV file';
      } else {
        seenInBatch.add(dupKey);
      }
    }

    const suggestion =
      !error && amount_minor !== null
        ? suggestCategoryAndTags(merchant, rawNote, normalizedMerchant, type, rawCategory)
        : { id: null, tags: [], reason: null };

    if (error) {
      errorCount += 1;
    } else {
      validCount += 1;
      if (is_duplicate) duplicateCount += 1;
    }

    previewRows.push({
      rowIndex: i + 1,
      rawDate,
      rawMerchant,
      rawAmount: rawAmountDisplay,
      date: parsedDate,
      merchant,
      normalizedMerchant,
      note: rawNote,
      type,
      is_refund,
      amount_minor,
      suggested_category_id: suggestion.id,
      suggested_tags: suggestion.tags,
      suggestion_reason: suggestion.reason,
      is_duplicate,
      duplicate_reason,
      error,
      selected: !error && !is_duplicate,
    });
  }

  return {
    rows: previewRows,
    summary: {
      total: previewRows.length,
      valid: validCount,
      duplicates: duplicateCount,
      errors: errorCount,
    },
  };
}

export async function commitCsvImport(
  db: DB,
  userId: string,
  params: {
    account_id: string;
    filename: string;
    rows: Array<{
      date: string;
      merchant: string;
      note: string;
      type: 'income' | 'expense';
      is_refund: boolean;
      amount_minor: number;
      category_id?: string | null;
      tags?: string[];
    }>;
    skipped_count: number;
    error_count: number;
  }
): Promise<CsvCommitResponse> {
  const account = await db.queryOne<{ id: string; name: string }>(
    'SELECT id, name FROM accounts WHERE id = ? AND user_id = ?',
    [params.account_id, userId]
  );

  if (!account) {
    throw new Error('Target account not found');
  }

  const ownedCats = await db.query<{ id: string; type: 'income' | 'expense' }>(
    'SELECT id, type FROM categories WHERE user_id = ?',
    [userId]
  );
  const ownedCatMap = new Map(ownedCats.map((c) => [c.id, c.type]));

  for (const row of params.rows) {
    if (row.category_id) {
      const catType = ownedCatMap.get(row.category_id);
      if (!catType) {
        throw new Error('One or more referenced categories do not belong to your account');
      }
      if (catType !== row.type) {
        throw new Error(`Category type (${catType}) does not match row type (${row.type})`);
      }
    }
  }

  const batchId = crypto.randomUUID();
  const createdAt = new Date().toISOString();

  await db.withTransaction(async (tx) => {
    await tx.execute(
      `INSERT INTO import_batches (id, user_id, account_id, filename, imported_count, skipped_count, error_count, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        batchId,
        userId,
        params.account_id,
        params.filename,
        params.rows.length,
        params.skipped_count,
        params.error_count,
        createdAt,
      ]
    );

    for (const row of params.rows) {
      await tx.execute(
        `INSERT INTO transactions (
          id, user_id, account_id, category_id, type, amount_minor, date, merchant, note,
          transfer_group_id, transfer_direction, is_refund, import_batch_id,
          reconciliation_status, tags_json, reimbursement_status, reimbursement_counterparty, reimbursable_minor, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?, 'uncleared', ?, 'none', '', 0, ?)`,
        [
          crypto.randomUUID(),
          userId,
          params.account_id,
          row.category_id ?? null,
          row.type,
          row.amount_minor,
          row.date,
          row.merchant,
          row.note,
          row.type === 'expense' && row.is_refund ? 1 : 0,
          batchId,
          JSON.stringify(row.tags ?? []),
          createdAt,
        ]
      );
    }
  });

  const batch: ImportBatch = {
    id: batchId,
    account_id: params.account_id,
    account_name: account.name,
    filename: params.filename,
    imported_count: params.rows.length,
    skipped_count: params.skipped_count,
    error_count: params.error_count,
    created_at: createdAt,
  };

  return {
    batch,
    imported: params.rows.length,
    skipped: params.skipped_count,
    errors: params.error_count,
  };
}

export async function listImportBatches(db: DB, userId: string): Promise<ImportBatch[]> {
  const rows = await db.query<ImportBatch>(
    `SELECT
      b.id,
      b.account_id,
      a.name AS account_name,
      b.filename,
      b.imported_count,
      b.skipped_count,
      b.error_count,
      b.created_at
    FROM import_batches b
    LEFT JOIN accounts a ON a.id = b.account_id AND a.user_id = b.user_id
    WHERE b.user_id = ?
    ORDER BY b.created_at DESC
    LIMIT 20`,
    [userId]
  );

  return rows.map((r) => ({
    ...r,
    imported_count: Number(r.imported_count),
    skipped_count: Number(r.skipped_count),
    error_count: Number(r.error_count),
  }));
}

export async function undoImportBatch(
  db: DB,
  userId: string,
  batchId: string
): Promise<{ deletedTransactions: number }> {
  const batch = await db.queryOne<{ id: string }>(
    'SELECT id FROM import_batches WHERE id = ? AND user_id = ?',
    [batchId, userId]
  );

  if (!batch) {
    throw new Error('Import batch not found');
  }

  const batchTxRows = await db.query<{ id: string }>(
    'SELECT id FROM transactions WHERE import_batch_id = ? AND user_id = ?',
    [batchId, userId]
  );
  await deleteReceiptFilesForTransactions(
    db,
    userId,
    batchTxRows.map((t) => t.id)
  );

  let deletedTransactions = 0;
  await db.withTransaction(async (tx) => {
    const res = await tx.execute(
      'DELETE FROM transactions WHERE import_batch_id = ? AND user_id = ?',
      [batchId, userId]
    );
    deletedTransactions = res.affectedRows;
    await tx.execute('DELETE FROM import_batches WHERE id = ? AND user_id = ?', [batchId, userId]);
  });

  return { deletedTransactions };
}
