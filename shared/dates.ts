import type { DateFormatOption } from './types.js';

const MONTH_NAMES_FULL = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
] as const;

const MONTH_NAMES_SHORT = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
] as const;

const MONTH_LOOKUP: Record<string, number> = {
  jan: 1,
  january: 1,
  feb: 2,
  february: 2,
  mar: 3,
  march: 3,
  apr: 4,
  april: 4,
  may: 5,
  jun: 6,
  june: 6,
  jul: 7,
  july: 7,
  aug: 8,
  august: 8,
  sep: 9,
  sept: 9,
  september: 9,
  oct: 10,
  october: 10,
  nov: 11,
  november: 11,
  dec: 12,
  december: 12,
};

export function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

export function daysInMonth(year: number, month: number): number {
  if (month < 1 || month > 12) return 0;
  if (month === 2) return isLeapYear(year) ? 29 : 28;
  if ([4, 6, 9, 11].includes(month)) return 30;
  return 31;
}

export function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

export function formatIsoDate(year: number, month: number, day: number): string {
  return `${String(year).padStart(4, '0')}-${pad2(month)}-${pad2(day)}`;
}

/**
 * Strictly validates a YYYY-MM-DD calendar date string (rejects 2026-02-29, 2026-04-31, etc.).
 */
export function isValidDateString(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (year < 1900 || year > 2100) return false;
  if (month < 1 || month > 12) return false;
  const maxDay = daysInMonth(year, month);
  return day >= 1 && day <= maxDay;
}

/**
 * Strictly validates a YYYY-MM month string.
 */
export function isValidMonthString(value: string): boolean {
  const match = /^(\d{4})-(\d{2})$/.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  return year >= 1900 && year <= 2100 && month >= 1 && month <= 12;
}

/**
 * Returns inclusive YYYY-MM-DD start and end boundaries for a calendar month
 * without ever constructing timezone-dependent Date objects.
 */
export function getMonthBounds(monthStr: string): { start: string; end: string } {
  if (!isValidMonthString(monthStr)) {
    throw new Error(`Invalid month string: ${monthStr}`);
  }
  const [yStr, mStr] = monthStr.split('-');
  const year = Number(yStr);
  const month = Number(mStr);
  const lastDay = daysInMonth(year, month);
  return {
    start: formatIsoDate(year, month, 1),
    end: formatIsoDate(year, month, lastDay),
  };
}

/**
 * Pure integer calendar month shift (no Date rollover bugs like Jan 31 + 1 month -> Mar 3).
 */
export function shiftMonth(monthStr: string, delta: number): string {
  if (!isValidMonthString(monthStr)) {
    throw new Error(`Invalid month string: ${monthStr}`);
  }
  const [yStr, mStr] = monthStr.split('-');
  const totalMonths = Number(yStr) * 12 + (Number(mStr) - 1) + delta;
  const year = Math.floor(totalMonths / 12);
  const month = ((totalMonths % 12) + 12) % 12 + 1;
  return `${String(year).padStart(4, '0')}-${pad2(month)}`;
}

/**
 * Returns `count` months ending at `anchorMonth` in chronological order (oldest first).
 */
export function getRecentMonths(anchorMonth: string, count: number): string[] {
  const result: string[] = [];
  for (let i = count - 1; i >= 0; i--) {
    result.push(shiftMonth(anchorMonth, -i));
  }
  return result;
}

export function getCurrentMonth(now: Date = new Date()): string {
  return `${now.getFullYear()}-${pad2(now.getMonth() + 1)}`;
}

export function getTodayDate(now: Date = new Date()): string {
  return formatIsoDate(now.getFullYear(), now.getMonth() + 1, now.getDate());
}

/**
 * Clamps a day number to the valid range for a given YYYY-MM month.
 */
export function dateInMonth(monthStr: string, day: number): string {
  const [yStr, mStr] = monthStr.split('-');
  const year = Number(yStr);
  const month = Number(mStr);
  const maxDay = daysInMonth(year, month);
  const clamped = Math.max(1, Math.min(day, maxDay));
  return formatIsoDate(year, month, clamped);
}

export function formatMonthLabel(monthStr: string, short = false): string {
  if (!isValidMonthString(monthStr)) return monthStr;
  const [yStr, mStr] = monthStr.split('-');
  const monthIdx = Number(mStr) - 1;
  const name = short ? MONTH_NAMES_SHORT[monthIdx] : MONTH_NAMES_FULL[monthIdx];
  return short ? `${name} '${yStr.slice(2)}` : `${name} ${yStr}`;
}

export function formatDisplayDate(dateStr: string): string {
  if (!isValidDateString(dateStr)) return dateStr;
  const [yStr, mStr, dStr] = dateStr.split('-');
  const monthName = MONTH_NAMES_SHORT[Number(mStr) - 1];
  return `${monthName} ${Number(dStr)}, ${yStr}`;
}

function buildValidDate(year: number, month: number, day: number): string | null {
  const fullYear = year < 100 ? (year >= 70 ? 1900 + year : 2000 + year) : year;
  if (fullYear < 1900 || fullYear > 2100) return null;
  if (month < 1 || month > 12) return null;
  if (day < 1 || day > daysInMonth(fullYear, month)) return null;
  return formatIsoDate(fullYear, month, day);
}

/**
 * Parses CSV date values according to selected DateFormatOption, returning YYYY-MM-DD or null.
 */
export function parseFlexibleDate(raw: string, format: DateFormatOption = 'auto'): string | null {
  const s = raw
    .trim()
    // Strip trailing timestamps like " 14:22:00", " 02:15 PM", "T14:22:00Z"
    .replace(/(?:T|\s+)\d{1,2}:\d{2}(?::\d{2})?(?:\s*[AP]M)?(?:\s*Z|[+-]\d{2}:?\d{2})?$/i, '')
    .trim();
  if (!s) return null;

  // Strip ISO time part e.g. 2026-03-01T12:00:00Z
  const isoMatch = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:T.*)?$/.exec(s);
  if (isoMatch && (format === 'auto' || format === 'YYYY-MM-DD')) {
    return buildValidDate(Number(isoMatch[1]), Number(isoMatch[2]), Number(isoMatch[3]));
  }

  const slashYmd = /^(\d{4})[/.-](\d{1,2})[/.-](\d{1,2})$/.exec(s);
  if (slashYmd && (format === 'auto' || format === 'YYYY/MM/DD' || format === 'YYYY-MM-DD')) {
    return buildValidDate(Number(slashYmd[1]), Number(slashYmd[2]), Number(slashYmd[3]));
  }

  // Named month: "Jan 15, 2026", "15 Jan 2026", "15-Dec-2026", "15/Dec/2026", "January 5 2026"
  if (format === 'auto' || format === 'MMM DD, YYYY') {
    const mdy = /^([A-Za-z]+)\.?[\s/-]+(\d{1,2}),?[\s/-]+(\d{2,4})$/.exec(s);
    if (mdy) {
      const m = MONTH_LOOKUP[mdy[1].toLowerCase()];
      if (m) return buildValidDate(Number(mdy[3]), m, Number(mdy[2]));
    }
    const dmy = /^(\d{1,2})[\s/-]+([A-Za-z]+)\.?,?[\s/-]+(\d{2,4})$/.exec(s);
    if (dmy) {
      const m = MONTH_LOOKUP[dmy[2].toLowerCase()];
      if (m) return buildValidDate(Number(dmy[3]), m, Number(dmy[1]));
    }
  }

  // Numeric slash/dash dates: a/b/y
  const numMatch = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})$/.exec(s);
  if (numMatch) {
    const a = Number(numMatch[1]);
    const b = Number(numMatch[2]);
    const y = Number(numMatch[3]);

    if (format === 'MM/DD/YYYY') {
      return buildValidDate(y, a, b);
    }
    if (format === 'DD/MM/YYYY') {
      return buildValidDate(y, b, a);
    }
    // Auto mode: disambiguate when one part > 12, default to MM/DD/YYYY otherwise
    if (a > 12 && b <= 12) {
      return buildValidDate(y, b, a);
    }
    return buildValidDate(y, a, b);
  }

  return null;
}
