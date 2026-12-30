import { describe, expect, it } from 'vitest';
import {
  formatMinor,
  minorToInputString,
  parseMoneyToMinor,
  parsePositiveMoneyToMinor,
  parseSignedMoneyToMinor,
  percentChangeMinor,
  percentOfMinor,
  sumMinor,
} from '../shared/money.js';

describe('integer minor-unit money utilities', () => {
  it('avoids classic IEEE-754 floating-point drift', () => {
    const a = parsePositiveMoneyToMinor('0.10')!;
    const b = parsePositiveMoneyToMinor('0.20')!;
    expect(sumMinor([a, b])).toBe(30);
    expect(formatMinor(sumMinor([a, b]), 'USD')).toBe('$0.30');

    // 19.99 * 100 in JS float is 1998.9999999999998; pure string parsing must yield 1999
    expect(parsePositiveMoneyToMinor('19.99')).toBe(1999);
    // 1.005 * 100 in JS float is 100.49999999999999; pure digit half-up rounding yields 101
    expect(parsePositiveMoneyToMinor('1.005')).toBe(101);
    expect(parsePositiveMoneyToMinor('9,999,999.99')).toBe(999999999);
  });

  it('parses accounting negatives, European decimals, and currency symbols', () => {
    expect(parseMoneyToMinor('($42.50)')).toEqual({ minor: 4250, isNegative: true });
    expect(parseMoneyToMinor('-$1,234.56')).toEqual({ minor: 123456, isNegative: true });
    expect(parseMoneyToMinor('1.234,56')).toEqual({ minor: 123456, isNegative: false });
    expect(parseMoneyToMinor('NPR 1,500.25')).toEqual({ minor: 150025, isNegative: false });
    expect(parseMoneyToMinor('Rs. 1,500.25')).toEqual({ minor: 150025, isNegative: false });
    expect(parseMoneyToMinor('रु 1,500.25')).toEqual({ minor: 150025, isNegative: false });
    expect(parseMoneyToMinor('-Rs 420.50')).toEqual({ minor: 42050, isNegative: true });
    expect(parseMoneyToMinor('45.50-')).toEqual({ minor: 4550, isNegative: true });
    expect(parseMoneyToMinor('0.00')).toEqual({ minor: 0, isNegative: false });
    expect(parseMoneyToMinor('not-a-number')).toBeNull();
  });

  it('rejects zero and negative values in parsePositiveMoneyToMinor', () => {
    expect(parsePositiveMoneyToMinor('0')).toBeNull();
    expect(parsePositiveMoneyToMinor('-10.00')).toBeNull();
    expect(parsePositiveMoneyToMinor('(5.00)')).toBeNull();
    expect(parseSignedMoneyToMinor('-420.00')).toBe(-42000);
  });

  it('formats minor units cleanly with NPR default and without float division', () => {
    expect(formatMinor(0)).toBe('Rs 0.00');
    expect(formatMinor(123456)).toBe('Rs 1,234.56');
    expect(formatMinor(-42005)).toBe('-Rs 420.05');
    expect(formatMinor(0, 'USD')).toBe('$0.00');
    expect(formatMinor(123456, 'USD')).toBe('$1,234.56');
    expect(formatMinor(-42005, 'USD')).toBe('-$420.05');
    expect(formatMinor(5000, 'USD', { showPlus: true })).toBe('+$50.00');
    expect(formatMinor(150025, 'INR')).toBe('₹1,500.25');
    expect(minorToInputString(1999)).toBe('19.99');
    expect(minorToInputString(-42000)).toBe('-420.00');
  });

  it('computes safe percentages without NaN or Infinity', () => {
    expect(percentOfMinor(8000, 10000)).toBe(80);
    expect(percentOfMinor(0, 0)).toBe(0);
    expect(percentOfMinor(500, 0)).toBe(100);
    expect(percentChangeMinor(12000, 10000)).toBe(20);
    expect(percentChangeMinor(10000, 0)).toBeNull();
  });
});
