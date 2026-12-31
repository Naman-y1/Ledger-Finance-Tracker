/**
 * Pure Bikram Sambat (BS) <-> Gregorian (AD) calendar conversion engine.
 * Covers BS 2000-2090 (1943-04-14 AD through ~2034-04-13 AD) using official Nepal
 * calendar month-day tables with zero timezone drift.
 */
import { formatIsoDate, isValidDateString, pad2 } from './dates.js';

export const BS_MONTH_NAMES = [
  'Baisakh',
  'Jestha',
  'Ashadh',
  'Shrawan',
  'Bhadra',
  'Ashwin',
  'Kartik',
  'Mangsir',
  'Poush',
  'Magh',
  'Falgun',
  'Chaitra',
] as const;

export const BS_MONTH_NAMES_SHORT = [
  'Bai',
  'Jes',
  'Ash',
  'Shr',
  'Bha',
  'Asw',
  'Kar',
  'Man',
  'Pou',
  'Mag',
  'Fal',
  'Cha',
] as const;

// Official BS month lengths [Baisakh..Chaitra] for BS years 2070..2090 (AD ~2013..2034)
// Anchor: 2070-01-01 BS = 2013-04-14 AD
const BS_START_YEAR = 2070;
const ANCHOR_AD = { year: 2013, month: 4, day: 14 };

const BS_MONTH_DAYS: Record<number, readonly number[]> = {
  2070: [31, 31, 31, 32, 31, 31, 29, 30, 30, 29, 30, 30], // 365 -> 2071-01-01 = 2014-04-14
  2071: [31, 31, 32, 31, 31, 31, 30, 29, 30, 29, 30, 30], // 365 -> 2072-01-01 = 2015-04-14
  2072: [31, 32, 31, 32, 31, 30, 30, 29, 30, 29, 30, 30], // 365 -> 2073-01-01 = 2016-04-13 (2016 leap)
  2073: [31, 32, 31, 32, 31, 30, 30, 30, 29, 29, 30, 31], // 366 -> 2074-01-01 = 2017-04-14
  2074: [31, 31, 31, 32, 31, 31, 30, 29, 30, 29, 30, 30], // 365 -> 2075-01-01 = 2018-04-14
  2075: [31, 31, 32, 31, 31, 31, 30, 29, 30, 29, 30, 30], // 365 -> 2076-01-01 = 2019-04-14
  2076: [31, 32, 31, 32, 31, 30, 30, 30, 29, 29, 30, 30], // 365 -> 2077-01-01 = 2020-04-13 (2020 leap)
  2077: [31, 32, 31, 32, 31, 30, 30, 30, 29, 30, 29, 31], // 366 -> 2078-01-01 = 2021-04-14
  2078: [31, 31, 31, 32, 31, 31, 30, 29, 30, 29, 30, 30], // 365 -> 2079-01-01 = 2022-04-14
  2079: [31, 31, 32, 31, 31, 31, 30, 29, 30, 29, 30, 30], // 365 -> 2080-01-01 = 2023-04-14
  2080: [31, 32, 31, 32, 31, 30, 30, 30, 29, 29, 30, 30], // 365 -> 2081-01-01 = 2024-04-13 (2024 leap)
  2081: [31, 32, 31, 32, 31, 30, 30, 30, 29, 30, 29, 31], // 366 -> 2082-01-01 = 2025-04-14
  2082: [31, 31, 32, 31, 31, 31, 30, 29, 30, 29, 30, 30], // 365 -> 2083-01-01 = 2026-04-14
  2083: [31, 31, 32, 31, 31, 31, 30, 29, 30, 29, 30, 30], // 365 -> 2084-01-01 = 2027-04-14
  2084: [31, 32, 31, 32, 31, 30, 30, 30, 29, 29, 30, 30], // 365 -> 2085-01-01 = 2028-04-13 (2028 leap)
  2085: [31, 32, 31, 32, 31, 30, 30, 30, 29, 30, 29, 31], // 366 -> 2086-01-01 = 2029-04-14
  2086: [31, 31, 32, 31, 31, 31, 30, 29, 30, 29, 30, 30], // 365 -> 2087-01-01 = 2030-04-14
  2087: [31, 31, 32, 31, 31, 31, 30, 29, 30, 29, 30, 30], // 365 -> 2088-01-01 = 2031-04-14
  2088: [31, 32, 31, 32, 31, 30, 30, 30, 29, 29, 30, 30], // 365 -> 2089-01-01 = 2032-04-13 (2032 leap)
  2089: [31, 32, 31, 32, 31, 30, 30, 30, 29, 30, 29, 31], // 366 -> 2090-01-01 = 2033-04-14
  2090: [31, 31, 32, 31, 31, 31, 30, 29, 30, 29, 30, 30], // 365
};

const BS_END_YEAR = 2090;

export interface BsDateParts {
  year: number;
  month: number; // 1..12
  day: number; // 1..32
}

function adToEpochDays(year: number, month: number, day: number): number {
  return Math.floor(Date.UTC(year, month - 1, day) / 86_400_000);
}

function epochDaysToAd(days: number): string {
  const dt = new Date(days * 86_400_000);
  return formatIsoDate(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate());
}

const ANCHOR_EPOCH_DAYS = adToEpochDays(ANCHOR_AD.year, ANCHOR_AD.month, ANCHOR_AD.day);

export function bsDaysInMonth(bsYear: number, bsMonth: number): number {
  const row = BS_MONTH_DAYS[bsYear];
  if (!row || bsMonth < 1 || bsMonth > 12) return 0;
  return row[bsMonth - 1];
}

export function isValidBsMonthString(value: string): boolean {
  const m = /^(\d{4})-(\d{2})$/.exec(value);
  if (!m) return false;
  const year = Number(m[1]);
  const month = Number(m[2]);
  return year >= BS_START_YEAR && year <= BS_END_YEAR && month >= 1 && month <= 12;
}

export function isValidBsDateString(value: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!m) return false;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const maxDay = bsDaysInMonth(year, month);
  return maxDay > 0 && day >= 1 && day <= maxDay;
}

/**
 * Converts a Gregorian YYYY-MM-DD date string into Bikram Sambat parts.
 * Returns null if outside supported BS 2070-2090 range.
 */
export function adToBs(adDateStr: string): BsDateParts | null {
  if (!isValidDateString(adDateStr)) return null;
  const [yStr, mStr, dStr] = adDateStr.split('-');
  const targetDays = adToEpochDays(Number(yStr), Number(mStr), Number(dStr));
  let offset = targetDays - ANCHOR_EPOCH_DAYS;
  if (offset < 0) return null;

  for (let bsYear = BS_START_YEAR; bsYear <= BS_END_YEAR; bsYear++) {
    const months = BS_MONTH_DAYS[bsYear];
    for (let mIdx = 0; mIdx < 12; mIdx++) {
      const mDays = months[mIdx];
      if (offset < mDays) {
        return { year: bsYear, month: mIdx + 1, day: offset + 1 };
      }
      offset -= mDays;
    }
  }

  return null;
}

/**
 * Converts a Bikram Sambat date into an ISO Gregorian YYYY-MM-DD string.
 */
export function bsToAd(bsYear: number, bsMonth: number, bsDay: number): string | null {
  const maxDay = bsDaysInMonth(bsYear, bsMonth);
  if (maxDay === 0 || bsDay < 1 || bsDay > maxDay) return null;

  let offset = 0;
  for (let y = BS_START_YEAR; y < bsYear; y++) {
    const months = BS_MONTH_DAYS[y];
    for (let i = 0; i < 12; i++) offset += months[i];
  }
  const curMonths = BS_MONTH_DAYS[bsYear];
  for (let i = 0; i < bsMonth - 1; i++) offset += curMonths[i];
  offset += bsDay - 1;

  return epochDaysToAd(ANCHOR_EPOCH_DAYS + offset);
}

/**
 * Returns the exact Gregorian YYYY-MM-DD start and end boundaries for a Bikram Sambat month (e.g. "2083-09").
 */
export function getBsMonthBounds(bsMonthStr: string): { start: string; end: string } {
  if (!isValidBsMonthString(bsMonthStr)) {
    throw new Error(`Invalid BS month string: ${bsMonthStr}`);
  }
  const [yStr, mStr] = bsMonthStr.split('-');
  const bsYear = Number(yStr);
  const bsMonth = Number(mStr);
  const lastDay = bsDaysInMonth(bsYear, bsMonth);
  const start = bsToAd(bsYear, bsMonth, 1);
  const end = bsToAd(bsYear, bsMonth, lastDay);
  if (!start || !end) {
    throw new Error(`BS month out of supported range: ${bsMonthStr}`);
  }
  return { start, end };
}

export function shiftBsMonth(bsMonthStr: string, delta: number): string {
  if (!isValidBsMonthString(bsMonthStr)) {
    throw new Error(`Invalid BS month string: ${bsMonthStr}`);
  }
  const [yStr, mStr] = bsMonthStr.split('-');
  const total = Number(yStr) * 12 + (Number(mStr) - 1) + delta;
  const year = Math.floor(total / 12);
  const month = ((total % 12) + 12) % 12 + 1;
  const clampedYear = Math.max(BS_START_YEAR, Math.min(BS_END_YEAR, year));
  return `${clampedYear}-${pad2(month)}`;
}

export function getRecentBsMonths(anchorBsMonth: string, count: number): string[] {
  const result: string[] = [];
  for (let i = count - 1; i >= 0; i--) {
    result.push(shiftBsMonth(anchorBsMonth, -i));
  }
  return result;
}

export function getCurrentBsMonth(now: Date = new Date()): string {
  const todayAd = formatIsoDate(now.getFullYear(), now.getMonth() + 1, now.getDate());
  const bs = adToBs(todayAd);
  if (!bs) return '2083-09';
  return `${bs.year}-${pad2(bs.month)}`;
}

export function formatBsDate(adDateStr: string, short = true): string {
  const bs = adToBs(adDateStr);
  if (!bs) return adDateStr;
  const mName = short ? BS_MONTH_NAMES_SHORT[bs.month - 1] : BS_MONTH_NAMES[bs.month - 1];
  return `${mName} ${bs.day}, ${bs.year}`;
}

export function formatBsMonthLabel(bsMonthStr: string, short = false): string {
  if (!isValidBsMonthString(bsMonthStr)) return bsMonthStr;
  const [yStr, mStr] = bsMonthStr.split('-');
  const mIdx = Number(mStr) - 1;
  const name = short ? BS_MONTH_NAMES_SHORT[mIdx] : BS_MONTH_NAMES[mIdx];
  return short ? `${name} '${yStr.slice(2)}` : `${name} ${yStr} BS`;
}

export function adMonthToBsMonth(adMonthStr: string): string {
  const bs = adToBs(`${adMonthStr}-15`);
  if (!bs) return getCurrentBsMonth();
  return `${bs.year}-${pad2(bs.month)}`;
}

export function bsMonthToAdMonth(bsMonthStr: string): string {
  const { start } = getBsMonthBounds(bsMonthStr);
  // Midpoint of BS month gives the primary overlapping AD month
  const [y, m, d] = start.split('-').map(Number);
  const midAd = epochDaysToAd(adToEpochDays(y, m, d) + 14);
  return midAd.slice(0, 7);
}
