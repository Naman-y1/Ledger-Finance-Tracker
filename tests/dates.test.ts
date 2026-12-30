import { describe, expect, it } from 'vitest';
import {
  daysInMonth,
  getMonthBounds,
  getRecentMonths,
  isValidDateString,
  parseFlexibleDate,
  shiftMonth,
} from '../shared/dates.js';

describe('calendar date and month-boundary utilities', () => {
  it('validates leap years and calendar bounds accurately', () => {
    expect(daysInMonth(2024, 2)).toBe(29);
    expect(daysInMonth(2026, 2)).toBe(28);
    expect(daysInMonth(2000, 2)).toBe(29);
    expect(daysInMonth(1900, 2)).toBe(28);

    expect(isValidDateString('2024-02-29')).toBe(true);
    expect(isValidDateString('2026-02-29')).toBe(false);
    expect(isValidDateString('2026-04-31')).toBe(false);
    expect(isValidDateString('2026-12-31')).toBe(true);
  });

  it('computes exact month boundaries and year rollovers', () => {
    expect(getMonthBounds('2026-02')).toEqual({ start: '2026-02-01', end: '2026-02-28' });
    expect(getMonthBounds('2024-02')).toEqual({ start: '2024-02-01', end: '2024-02-29' });
    expect(shiftMonth('2026-01', -1)).toBe('2025-12');
    expect(shiftMonth('2026-12', 1)).toBe('2027-01');
    expect(getRecentMonths('2026-03', 6)).toEqual([
      '2025-10',
      '2025-11',
      '2025-12',
      '2026-01',
      '2026-02',
      '2026-03',
    ]);
  });

  it('parses flexible CSV date formats cleanly', () => {
    expect(parseFlexibleDate('2026-12-27', 'YYYY-MM-DD')).toBe('2026-12-27');
    expect(parseFlexibleDate('12/27/2026', 'MM/DD/YYYY')).toBe('2026-12-27');
    expect(parseFlexibleDate('27/12/2026', 'DD/MM/YYYY')).toBe('2026-12-27');
    expect(parseFlexibleDate('Dec 27, 2026', 'MMM DD, YYYY')).toBe('2026-12-27');
    expect(parseFlexibleDate('27/12/2026', 'auto')).toBe('2026-12-27');
    expect(parseFlexibleDate('02/30/2026', 'MM/DD/YYYY')).toBeNull();
  });
});
