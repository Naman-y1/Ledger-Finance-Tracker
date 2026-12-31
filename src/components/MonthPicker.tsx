import { useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import type { CalendarSystem } from '@shared/types';
import { formatMonthLabel, getCurrentMonth, pad2, shiftMonth } from '@shared/dates';
import {
  BS_MONTH_NAMES,
  adMonthToBsMonth,
  formatBsMonthLabel,
  getCurrentBsMonth,
  isValidBsMonthString,
  shiftBsMonth,
} from '@shared/bsCalendar';
import { useLedger } from '../lib/ledgerContext';

interface MonthPickerProps {
  value: string;
  onChange: (month: string) => void;
  calendarSystem?: CalendarSystem;
}

const BS_YEARS = Array.from({ length: 16 }, (_, idx) => 2075 + idx);

export function MonthPicker({ value, onChange, calendarSystem: propCal }: MonthPickerProps) {
  const ledger = useLedger();
  const cal = propCal ?? ledger.calendarSystem;
  const [bsPickerOpen, setBsPickerOpen] = useState(false);

  const safeValue =
    cal === 'bs'
      ? isValidBsMonthString(value)
        ? value
        : adMonthToBsMonth(value)
      : value;

  const currentMonth = cal === 'bs' ? getCurrentBsMonth() : getCurrentMonth();
  const isCurrent = safeValue === currentMonth;

  const handleShift = (delta: number) => {
    onChange(cal === 'bs' ? shiftBsMonth(safeValue, delta) : shiftMonth(safeValue, delta));
  };

  const [bsYearStr, bsMonthStr] = safeValue.split('-');
  const bsYear = Number(bsYearStr) || 2083;
  const bsMonthNum = Number(bsMonthStr) || 1;

  return (
    <div className="relative inline-flex items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--surface)] p-1 shadow-[var(--shadow-sm)]">
      <button
        type="button"
        onClick={() => handleShift(-1)}
        className="flex h-7 w-7 items-center justify-center rounded-md text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
        aria-label="Previous month"
      >
        <ChevronLeft className="h-4 w-4" strokeWidth={1.6} />
      </button>

      {cal === 'bs' ? (
        <button
          type="button"
          onClick={() => setBsPickerOpen((o) => !o)}
          className="flex items-center gap-1.5 rounded-md px-2.5 py-1 text-sm font-medium text-[var(--text-primary)] hover:bg-[var(--surface-hover)] select-none"
          aria-label="Select Bikram Sambat month"
        >
          <span>{formatBsMonthLabel(safeValue)}</span>
        </button>
      ) : (
        <label className="relative flex cursor-pointer items-center px-2.5 py-1 text-sm font-medium text-[var(--text-primary)] select-none">
          <span>{formatMonthLabel(safeValue)}</span>
          <input
            type="month"
            value={safeValue}
            onChange={(e) => {
              if (e.target.value) onChange(e.target.value);
            }}
            className="absolute inset-0 cursor-pointer opacity-0"
            aria-label="Select month"
          />
        </label>
      )}

      <button
        type="button"
        onClick={() => handleShift(1)}
        className="flex h-7 w-7 items-center justify-center rounded-md text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
        aria-label="Next month"
      >
        <ChevronRight className="h-4 w-4" strokeWidth={1.6} />
      </button>

      {!isCurrent && (
        <button
          type="button"
          onClick={() => {
            setBsPickerOpen(false);
            onChange(currentMonth);
          }}
          className="ml-0.5 rounded-md px-2 py-1 text-xs font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
        >
          Today
        </button>
      )}

      {cal === 'bs' && bsPickerOpen && (
        <>
          <div
            className="fixed inset-0 z-30"
            onClick={() => setBsPickerOpen(false)}
          />
          <div className="absolute right-0 top-11 z-40 w-64 rounded-xl border border-[var(--border-strong)] bg-[var(--surface)] p-3 shadow-[var(--shadow-modal)] space-y-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-[var(--text-secondary)]">BS year</span>
              <select
                value={bsYear}
                onChange={(e) => onChange(`${e.target.value}-${pad2(bsMonthNum)}`)}
                className="font-mono-num h-7 rounded-md border border-[var(--border-strong)] bg-[var(--surface-subtle)] px-2 text-xs text-[var(--text-primary)]"
              >
                {BS_YEARS.map((y) => (
                  <option key={y} value={y}>
                    {y} BS
                  </option>
                ))}
              </select>
            </div>
            <div className="grid grid-cols-3 gap-1">
              {BS_MONTH_NAMES.map((mName, idx) => {
                const mNum = idx + 1;
                const active = mNum === bsMonthNum;
                return (
                  <button
                    key={mName}
                    type="button"
                    onClick={() => {
                      onChange(`${bsYear}-${pad2(mNum)}`);
                      setBsPickerOpen(false);
                    }}
                    className={`h-7 rounded-md text-xs font-medium transition-colors ${
                      active
                        ? 'bg-[var(--btn-primary-bg)] text-[var(--btn-primary-text)]'
                        : 'text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    {mName.slice(0, 3)}
                  </button>
                );
              })}
            </div>
          </div>
        </>
      )}
    </div>
  );
}
