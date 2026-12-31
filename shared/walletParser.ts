import { getTodayDate, parseFlexibleDate } from './dates.js';
import { parseMoneyToMinor } from './money.js';
import type { CsvColumnMapping } from './types.js';

export interface ParsedWalletTransaction {
  provider: 'eSewa' | 'Khalti' | 'connectIPS' | 'Fonepay' | 'Bank SMS' | 'Generic';
  type: 'income' | 'expense';
  amount_minor: number;
  date: string;
  merchant: string;
  note: string;
}

/**
 * Parses copied SMS or email confirmation text from Nepali digital wallets and local banks
 * (eSewa, Khalti, connectIPS, Fonepay, Nabil, NIC Asia, Global IME, NMB, Sanima, etc.)
 * into structured minor-unit transaction fields for one-click modal pre-fill.
 */
export function parseWalletSmsText(rawText: string, fallbackDate = getTodayDate()): ParsedWalletTransaction | null {
  const text = rawText.replace(/\s+/g, ' ').trim();
  if (!text) return null;

  const lower = text.toLowerCase();

  let provider: ParsedWalletTransaction['provider'] = 'Generic';
  if (lower.includes('esewa')) provider = 'eSewa';
  else if (lower.includes('khalti')) provider = 'Khalti';
  else if (lower.includes('connectips') || lower.includes('cips')) provider = 'connectIPS';
  else if (lower.includes('fonepay')) provider = 'Fonepay';
  else if (/(a\/c|acct|account|nabil|nic asia|global ime|nmb|sanima|himalayan|siddhartha|prabhu|bank)/i.test(text)) {
    provider = 'Bank SMS';
  }

  // Extract amount preceded by NPR / Rs / Rs. / रु / USD / INR
  const amountRegex = /(?:NPR|NRs\.?|Rs\.?|रु\.?|USD|INR|\$|₹)\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)/i;
  let amountMatch = amountRegex.exec(text);
  if (!amountMatch) {
    // Fallback: "amount of 1,250.00" or "paid 500"
    amountMatch = /(?:amount(?:\s+of)?|paid|received|debited|credited|transferred|sent)\s+([0-9][0-9,]*(?:\.[0-9]{1,2})?)/i.exec(
      text
    );
  }
  if (!amountMatch) return null;

  const parsedMoney = parseMoneyToMinor(amountMatch[1]);
  if (!parsedMoney || parsedMoney.minor <= 0) return null;

  // Determine direction (income vs expense)
  const isIncome =
    /\b(credited|received|deposited|refund|cashback|loaded\s+into|incoming|cr\b)/i.test(text) &&
    !/\b(debited|paid\s+to|sent\s+to|transferred\s+to|withdrawn|purchase|dr\b)/i.test(text);
  const type: 'income' | 'expense' = isIncome ? 'income' : 'expense';

  // Extract date if present (YYYY-MM-DD, DD/MM/YYYY, MM/DD/YYYY, DD-MM-YYYY, MMM DD YYYY)
  let date = fallbackDate;
  const isoDate = /\b(\d{4}[-/]\d{1,2}[-/]\d{1,2})\b/.exec(text);
  const slashDate = /\b(\d{1,2}[-/]\d{1,2}[-/]\d{2,4})\b/.exec(text);
  const namedDate = /\b([A-Za-z]{3,9}\s+\d{1,2},?\s+\d{4})\b/.exec(text);

  if (isoDate) {
    date = parseFlexibleDate(isoDate[1], 'YYYY-MM-DD') ?? fallbackDate;
  } else if (namedDate) {
    date = parseFlexibleDate(namedDate[1], 'MMM DD, YYYY') ?? fallbackDate;
  } else if (slashDate) {
    date = parseFlexibleDate(slashDate[1], 'auto') ?? fallbackDate;
  }

  // Extract merchant / counterparty
  let merchant = '';
  const merchantPatterns = [
    /(?:paid\s+to|sent\s+to|transferred\s+to|payment\s+(?:for|to)|merchant[:\s]+|to\s+merchant)\s+([A-Za-z0-9&.'()\-\s]{2,48}?)(?=\s+(?:on|via|ref|tx|id|bal|avail|with|using|from|for\s+a\/c|[.,;]|$))/i,
    /\b(?:to|at)\s+([A-Za-z0-9&.'()\-\s]{2,48}?)(?=\s+(?:on|via|ref|tx|id|bal|avail|with|using|from|for\s+a\/c|[.,;]|$))/i,
    /(?:received\s+from|from)\s+([A-Za-z0-9&.'()\-\s]{2,48}?)(?=\s+(?:on|via|ref|tx|id|bal|avail|into|in|[.,;]|$))/i,
    /(?:for)\s+([A-Za-z0-9&.'()\-\s]{2,42}?)(?=\s+(?:on|via|ref|tx|id|bal|[.,;]|$))/i,
  ];

  for (const pat of merchantPatterns) {
    const m = pat.exec(text);
    if (m && m[1]) {
      const cleaned = m[1].trim().replace(/[.,;:]+$/, '');
      if (cleaned.length >= 2 && !/^(your|the|a\/c|account|npr|rs)$/i.test(cleaned)) {
        merchant = cleaned;
        break;
      }
    }
  }

  if (!merchant) {
    merchant = `${provider} ${type === 'income' ? 'Receipt' : 'Payment'}`;
  }

  // Extract reference ID if present
  const refMatch = /(?:ref(?:erence)?|txn|tx|code|id)[\s.:#-]*([A-Z0-9-]{4,24})/i.exec(text);
  const note = refMatch
    ? `Parsed from ${provider} (Ref: ${refMatch[1]})`
    : `Parsed from ${provider} alert`;

  return {
    provider,
    type,
    amount_minor: parsedMoney.minor,
    date,
    merchant,
    note,
  };
}

export interface WalletCsvPreset {
  id: string;
  label: string;
  description: string;
  mapping: Partial<CsvColumnMapping>;
}

export const WALLET_CSV_PRESETS: ReadonlyArray<WalletCsvPreset> = [
  {
    id: 'esewa',
    label: 'eSewa Statement',
    description: 'Date, Description, Dr., Cr. columns',
    mapping: {
      dateColumn: 'Date',
      merchantColumn: 'Description',
      amountMode: 'split',
      debitColumn: 'Dr.',
      creditColumn: 'Cr.',
      dateFormat: 'YYYY-MM-DD',
    },
  },
  {
    id: 'khalti',
    label: 'Khalti Statement',
    description: 'Date, Particular, Debit, Credit columns',
    mapping: {
      dateColumn: 'Date',
      merchantColumn: 'Particular',
      amountMode: 'split',
      debitColumn: 'Debit',
      creditColumn: 'Credit',
      dateFormat: 'YYYY-MM-DD',
    },
  },
  {
    id: 'connectips',
    label: 'connectIPS / Local Bank',
    description: 'Txn Date, Remarks, Debit, Credit columns',
    mapping: {
      dateColumn: 'Txn Date',
      merchantColumn: 'Remarks',
      amountMode: 'split',
      debitColumn: 'Debit',
      creditColumn: 'Credit',
      dateFormat: 'DD/MM/YYYY',
    },
  },
];
