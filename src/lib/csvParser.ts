import type { CsvColumnMapping } from '@shared/types';
import { dateInMonth, getCurrentMonth } from '@shared/dates';

export interface ParsedCsvFile {
  headers: string[];
  rows: string[][];
}

/**
 * RFC-4180 compliant CSV parser handling BOM, quoted commas, escaped quotes (""),
 * and both CRLF and LF line endings.
 */
export function parseCsvText(input: string): ParsedCsvFile {
  const text = input.replace(/^\uFEFF/, '');
  const records: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];

    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(cell);
      cell = '';
    } else if (ch === '\r') {
      if (text[i + 1] === '\n') i += 1;
      row.push(cell);
      records.push(row);
      row = [];
      cell = '';
    } else if (ch === '\n') {
      row.push(cell);
      records.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }

  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    records.push(row);
  }

  const nonEmpty = records.filter((r) => r.some((c) => c.trim().length > 0));
  if (nonEmpty.length === 0) {
    return { headers: [], rows: [] };
  }

  const seenNames = new Map<string, number>();
  const headers = nonEmpty[0].map((raw, idx) => {
    const base = raw.trim() || `Column ${idx + 1}`;
    const count = seenNames.get(base) ?? 0;
    seenNames.set(base, count + 1);
    return count === 0 ? base : `${base} (${count + 1})`;
  });

  const rows = nonEmpty.slice(1).map((r) => {
    const padded = r.slice(0, headers.length);
    while (padded.length < headers.length) padded.push('');
    return padded;
  });

  return { headers, rows };
}

/**
 * Auto-detects likely CSV columns from common bank/card statement headers.
 */
export function autoDetectMapping(headers: string[]): CsvColumnMapping {
  const findHeader = (patterns: RegExp[]): string => {
    for (const p of patterns) {
      const hit = headers.find((h) => p.test(h.trim()));
      if (hit) return hit;
    }
    return '';
  };

  const dateColumn =
    findHeader([/^date$/i, /post(ed)?\s*date/i, /trans(action)?\s*date/i, /txn\s*date/i, /value\s*date/i, /date/i]) ||
    headers[0] ||
    '';

  const merchantColumn =
    findHeader([
      /^merchant$/i,
      /^description$/i,
      /^particulars?$/i,
      /^remarks?$/i,
      /^narration$/i,
      /^payee$/i,
      /^name$/i,
      /merchant|description|particular|remark|narration|payee|details|vendor/i,
    ]) ||
    headers[1] ||
    '';

  const debitColumn = findHeader([/^debit$/i, /^dr\.?$/i, /withdraw(al)?|outflow|charge|debit/i]);
  const creditColumn = findHeader([/^credit$/i, /^cr\.?$/i, /deposit|inflow|credit/i]);
  const amountColumn = findHeader([/^amount$/i, /^total$/i, /^value$/i, /amount/i]);
  const categoryColumn = findHeader([/^category$/i, /category|group/i]);
  const noteColumn = findHeader([/^note$/i, /^memo$/i, /note|memo|reference/i]);

  const useSplit = Boolean((debitColumn || creditColumn) && !amountColumn);

  return {
    dateColumn,
    merchantColumn,
    amountMode: useSplit ? 'split' : 'single',
    amountColumn: useSplit ? '' : amountColumn || headers[2] || '',
    debitColumn: useSplit ? debitColumn : '',
    creditColumn: useSplit ? creditColumn : '',
    categoryColumn,
    noteColumn,
    dateFormat: 'auto',
    signConvention: 'negative_expense',
  };
}

/**
 * Generates a realistic downloadable sample CSV including:
 * - A duplicate of a seeded Trader Joe's entry (so deduplication highlights immediately)
 * - Known merchants for auto-category suggestion
 * - A refund/credit entry and a formatted accounting negative
 */
export function buildSampleCsv(): string {
  const m = getCurrentMonth();
  const lines = [
    'Date,Description,Amount,Category,Memo',
    `${dateInMonth(m, 3)},Trader Joe's,-142.85,,Weekly groceries (duplicate test)`,
    `${dateInMonth(m, 9)},Blue Bottle Coffee,-14.50,,Iced latte`,
    `${dateInMonth(m, 13)},Whole Foods Market,-87.40,,Fresh produce`,
    `${dateInMonth(m, 15)},Acme Advisory Retainer,425.00,Freelance,Client milestone payment`,
    `${dateInMonth(m, 19)},Shell Station,(48.20),,Highway fuel`,
    `${dateInMonth(m, 21)},CVS Pharmacy,-31.75,,First aid supplies`,
  ];
  return lines.join('\r\n');
}
