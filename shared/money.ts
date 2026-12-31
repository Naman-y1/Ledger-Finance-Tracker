/**
 * Strict integer minor-unit money arithmetic.
 * Never uses binary floating-point parsing or multiplication (parseFloat / * 100)
 * so values like 0.1 + 0.2, 19.99, or 1.005 never suffer IEEE-754 drift.
 */

export interface ParsedMoney {
  /** Always non-negative integer minor units (e.g., 1999 for $19.99). */
  minor: number;
  /** True when the input had a negative sign or accounting parentheses like (42.50). */
  isNegative: boolean;
}

export interface FormatMoneyOptions {
  /** Prefix positive amounts with '+' when true (e.g. +$120.00). */
  showPlus?: boolean;
  /** Render negative numbers with leading minus before currency symbol (default true). */
  signed?: boolean;
  /** Compact formatting for chart axes (e.g. $1.2k). Keeps integer rounding exact. */
  compact?: boolean;
  /** Number grouping style: standard (125,000.00) or south_asian (1,25,000.00 Lakh/Crore). */
  numberFormat?: NumberFormatStyle;
}

import type { NumberFormatStyle, SupportedCurrency } from './types.js';

export const DEFAULT_CURRENCY: SupportedCurrency = 'NPR';

export const FX_MICROS_SCALE = 1_000_000;

/**
 * Default approximate FX rates relative to 1 unit of currency -> NPR in integer micros
 * (users can customize or add dated snapshots per pair at any time).
 */
export const DEFAULT_RATES_TO_NPR_MICROS: Record<SupportedCurrency, number> = {
  NPR: 1_000_000,
  INR: 1_600_000,
  USD: 136_000_000,
  EUR: 148_000_000,
  GBP: 172_000_000,
  CAD: 98_000_000,
  AUD: 88_000_000,
  JPY: 900_000,
};

export const SUPPORTED_CURRENCIES: ReadonlyArray<{
  code: SupportedCurrency;
  symbol: string;
  name: string;
}> = [
  { code: 'NPR', symbol: 'Rs', name: 'Nepalese Rupee' },
  { code: 'USD', symbol: '$', name: 'US Dollar' },
  { code: 'INR', symbol: '₹', name: 'Indian Rupee' },
  { code: 'EUR', symbol: '€', name: 'Euro' },
  { code: 'GBP', symbol: '£', name: 'British Pound' },
  { code: 'CAD', symbol: 'CA$', name: 'Canadian Dollar' },
  { code: 'AUD', symbol: 'A$', name: 'Australian Dollar' },
  { code: 'JPY', symbol: '¥', name: 'Japanese Yen' },
];

const CURRENCY_SYMBOLS: Record<string, string> = {
  NPR: 'Rs ',
  USD: '$',
  INR: '₹',
  EUR: '€',
  GBP: '£',
  CAD: 'CA$',
  AUD: 'A$',
  JPY: '¥',
};

export function getCurrencySymbol(currency: string): string {
  return CURRENCY_SYMBOLS[currency.toUpperCase()] ?? `${currency.toUpperCase()} `;
}

export function assertSafeMinor(value: number, label = 'amount_minor'): number {
  if (!Number.isSafeInteger(value)) {
    throw new Error(`${label} must be a safe integer minor unit, got ${String(value)}`);
  }
  return value;
}

export function sumMinor(values: readonly number[]): number {
  let total = 0;
  for (const v of values) {
    assertSafeMinor(v);
    total += v;
    assertSafeMinor(total, 'sum_minor');
  }
  return total;
}

/**
 * Pure string-to-integer-minor-unit parser.
 * Accepts:
 *   "123.45", "$1,234.50", "-45.60", "(45.60)", "+89.1", "100", "1.234,56", "NPR 1,500.25"
 * Rounds half-up cleanly on >2 decimal digits using integer digits only.
 */
export function parseMoneyToMinor(raw: string | number | null | undefined): ParsedMoney | null {
  if (raw === null || raw === undefined) return null;

  let str = typeof raw === 'number' ? raw.toString() : String(raw);
  str = str.trim();
  if (!str) return null;

  // Detect accounting parentheses e.g. "(45.60)" or "($1,200.00)"
  let isNegative = false;
  if (str.startsWith('(') && str.endsWith(')')) {
    isNegative = true;
    str = str.slice(1, -1).trim();
  }

  // Strip currency symbols / letters / non-breaking spaces
  str = str.replace(/[\u00A0\s]/g, '');
  str = str.replace(/^(USD|EUR|GBP|INR|NPR|CAD|AUD|JPY|RS\.?|रु\.?)/i, '');
  str = str.replace(/(USD|EUR|GBP|INR|NPR|CAD|AUD|JPY|CR\.?|DR\.?)$/i, (match) => {
    if (match.toUpperCase().startsWith('DR')) isNegative = true;
    return '';
  });
  str = str.replace(/[$€£₹¥]/g, '');

  // Leading or trailing sign
  if (str.startsWith('-')) {
    isNegative = true;
    str = str.slice(1);
  } else if (str.startsWith('+')) {
    str = str.slice(1);
  } else if (str.endsWith('-')) {
    isNegative = true;
    str = str.slice(0, -1);
  }

  // Re-strip currency symbols if sign appeared before '$' e.g. "-$45.00" or "-Rs 45.00"
  str = str.replace(/^(RS\.?|रु\.?)/i, '');
  str = str.replace(/[$€£₹¥]/g, '');

  if (!str) return null;

  // Determine decimal vs thousands separator
  const hasComma = str.includes(',');
  const hasDot = str.includes('.');
  let normalized = str;

  if (hasComma && hasDot) {
    const lastComma = str.lastIndexOf(',');
    const lastDot = str.lastIndexOf('.');
    if (lastComma > lastDot) {
      // European format: 1.234,56 -> 1234.56
      normalized = str.replace(/\./g, '').replace(',', '.');
    } else {
      // Standard format: 1,234.56 -> 1234.56
      normalized = str.replace(/,/g, '');
    }
  } else if (hasComma && !hasDot) {
    const parts = str.split(',');
    const isStandardThousands = parts.every((p, idx) =>
      idx === 0 ? p.length >= 1 && p.length <= 3 : p.length === 3
    );
    const isSouthAsianThousands =
      parts.length >= 3 &&
      parts[parts.length - 1].length === 3 &&
      parts.slice(1, -1).every((p) => p.length === 2) &&
      parts[0].length >= 1 &&
      parts[0].length <= 2;

    if (parts.length === 2 && parts[1].length >= 1 && parts[1].length <= 2) {
      // Single comma with 1-2 decimals e.g. "45,50"
      normalized = `${parts[0]}.${parts[1]}`;
    } else if (isStandardThousands || isSouthAsianThousands) {
      // Thousands grouping e.g. "1,200", "1,200,000", or South Asian "1,25,000"
      normalized = parts.join('');
    } else {
      return null;
    }
  }

  // Validate pure digits with optional single decimal point
  if (!/^\d+(\.\d+)?$/.test(normalized)) {
    return null;
  }

  const [wholeStr, fracStr = ''] = normalized.split('.');
  // Guard against overflow before arithmetic
  if (wholeStr.length > 13) return null;

  const wholeBig = BigInt(wholeStr);
  let centsBig = 0n;

  if (fracStr.length === 0) {
    centsBig = 0n;
  } else if (fracStr.length === 1) {
    centsBig = BigInt(fracStr) * 10n;
  } else if (fracStr.length === 2) {
    centsBig = BigInt(fracStr);
  } else {
    // Pure integer half-up rounding on 3rd decimal digit
    centsBig = BigInt(fracStr.slice(0, 2));
    const thirdDigit = Number(fracStr[2]);
    if (thirdDigit >= 5) {
      centsBig += 1n;
    }
  }

  const totalBig = wholeBig * 100n + centsBig;
  if (totalBig > BigInt(Number.MAX_SAFE_INTEGER)) {
    return null;
  }

  const minor = Number(totalBig);
  return {
    minor,
    isNegative: minor === 0 ? false : isNegative,
  };
}

/**
 * Parses a user-entered positive monetary string into strictly positive minor units (> 0).
 * Returns null if invalid, zero, or negative.
 */
export function parsePositiveMoneyToMinor(raw: string): number | null {
  const parsed = parseMoneyToMinor(raw);
  if (!parsed || parsed.isNegative || parsed.minor <= 0) {
    return null;
  }
  return parsed.minor;
}

/**
 * Parses a monetary string that may be negative, zero, or positive (e.g. account initial balance).
 * Returns signed integer minor units or null if invalid.
 */
export function parseSignedMoneyToMinor(raw: string): number | null {
  const parsed = parseMoneyToMinor(raw);
  if (!parsed) return null;
  return parsed.isNegative ? -parsed.minor : parsed.minor;
}

function addThousandsCommas(
  intDigits: string,
  style: NumberFormatStyle = 'standard'
): string {
  if (style === 'south_asian') {
    if (intDigits.length <= 3) return intDigits;
    const lastThree = intDigits.slice(-3);
    const rest = intDigits.slice(0, -3);
    return `${rest.replace(/\B(?=(\d{2})+(?!\d))/g, ',')},${lastThree}`;
  }
  return intDigits.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

/**
 * Formats integer minor units to exact decimal currency string using pure integer math.
 */
export function formatMinor(
  minor: number,
  currency: string = DEFAULT_CURRENCY,
  options: FormatMoneyOptions = {}
): string {
  const safe = Number.isFinite(minor) ? Math.trunc(minor) : 0;
  const { showPlus = false, signed = true, compact = false, numberFormat = 'standard' } = options;
  const symbol = getCurrencySymbol(currency);
  const isNeg = safe < 0;
  const abs = Math.abs(safe);

  const signPrefix = isNeg && signed ? '-' : !isNeg && showPlus && safe > 0 ? '+' : '';

  if (compact) {
    if (numberFormat === 'south_asian') {
      if (abs >= 1_000_000_000) {
        // >= 1 Crore (1,00,00,000.00)
        const tenthsCr = Math.round(abs / 100_000_000);
        const whole = Math.floor(tenthsCr / 10);
        const dec = tenthsCr % 10;
        return `${signPrefix}${symbol}${dec === 0 ? whole : `${whole}.${dec}`}Cr`;
      }
      if (abs >= 10_000_000) {
        // >= 1 Lakh (1,00,000.00)
        const tenthsL = Math.round(abs / 1_000_000);
        const whole = Math.floor(tenthsL / 10);
        const dec = tenthsL % 10;
        return `${signPrefix}${symbol}${dec === 0 ? whole : `${whole}.${dec}`}L`;
      }
    }
    // Integer-based compact notation for chart axes
    if (abs >= 100_000_000) {
      const tenthsM = Math.round(abs / 10_000_000);
      const whole = Math.floor(tenthsM / 10);
      const dec = tenthsM % 10;
      return `${signPrefix}${symbol}${dec === 0 ? whole : `${whole}.${dec}`}M`;
    }
    if (abs >= 100_000) {
      const tenthsK = Math.round(abs / 10_000);
      const whole = Math.floor(tenthsK / 10);
      const dec = tenthsK % 10;
      return `${signPrefix}${symbol}${dec === 0 ? whole : `${whole}.${dec}`}k`;
    }
    const dollars = Math.round(abs / 100);
    return `${signPrefix}${symbol}${dollars}`;
  }

  const whole = Math.floor(abs / 100);
  const cents = abs % 100;
  const wholeFormatted = addThousandsCommas(String(whole), numberFormat);
  const centsFormatted = String(cents).padStart(2, '0');

  return `${signPrefix}${symbol}${wholeFormatted}.${centsFormatted}`;
}

/**
 * Pure BigInt FX conversion using integer rate_micros (rate * 1_000_000).
 * Rounds half-up cleanly without floating-point drift.
 */
export function convertMinorWithRateMicros(amountMinor: number, rateMicros: number): number {
  if (amountMinor === 0 || rateMicros === FX_MICROS_SCALE) return Math.trunc(amountMinor);
  const isNeg = amountMinor < 0;
  const absAmt = BigInt(Math.abs(Math.trunc(amountMinor)));
  const rate = BigInt(Math.max(0, Math.trunc(rateMicros)));
  const scale = BigInt(FX_MICROS_SCALE);
  const converted = Number((absAmt * rate + scale / 2n) / scale);
  return isNeg ? -converted : converted;
}

/**
 * Parses a decimal FX rate string (e.g. "136.50" or "0.00735") into positive integer micros.
 */
export function parseRateToMicros(raw: string): number | null {
  const s = raw.trim();
  if (!/^\d+(\.\d+)?$/.test(s)) return null;
  const [whole, frac = ''] = s.split('.');
  if (whole.length > 9) return null;
  const padded = (frac + '000000').slice(0, 6);
  const seventh = frac.length > 6 ? Number(frac[6]) : 0;
  const micros = BigInt(whole) * BigInt(FX_MICROS_SCALE) + BigInt(padded) + (seventh >= 5 ? 1n : 0n);
  if (micros <= 0n || micros > BigInt(Number.MAX_SAFE_INTEGER)) return null;
  return Number(micros);
}

export function microsToRateString(rateMicros: number): string {
  const safe = Math.max(0, Math.trunc(rateMicros));
  const whole = Math.floor(safe / FX_MICROS_SCALE);
  const frac = String(safe % FX_MICROS_SCALE).padStart(6, '0').replace(/0+$/, '');
  return frac ? `${whole}.${frac}` : `${whole}.00`;
}

/**
 * Converts integer minor units into a plain editable decimal string ("1234.50" or "-420.00")
 * without floating-point division.
 */
export function minorToInputString(minor: number): string {
  const safe = Math.trunc(minor);
  const isNeg = safe < 0;
  const abs = Math.abs(safe);
  const whole = Math.floor(abs / 100);
  const cents = String(abs % 100).padStart(2, '0');
  return `${isNeg ? '-' : ''}${whole}.${cents}`;
}

/**
 * Computes percentage of numerator / denominator rounded to 1 decimal place using integer scaling.
 * Returns 0 when denominator <= 0 and numerator <= 0, or 100 when denominator === 0 and numerator > 0.
 */
export function percentOfMinor(numerator: number, denominator: number): number {
  if (denominator <= 0) {
    return numerator > 0 ? 100 : 0;
  }
  if (numerator <= 0) return 0;
  const tenths = Math.round((numerator * 1000) / denominator);
  return tenths / 10;
}

/**
 * Computes percentage change ((current - previous) / |previous|) * 100 rounded to 1 decimal place.
 * Returns null when previous === 0 so callers never render NaN% or Infinity%.
 */
export function percentChangeMinor(current: number, previous: number): number | null {
  if (previous === 0) return null;
  const diff = current - previous;
  const tenths = Math.round((diff * 1000) / Math.abs(previous));
  return tenths / 10;
}
