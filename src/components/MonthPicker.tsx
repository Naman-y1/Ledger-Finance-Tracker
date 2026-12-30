import { ChevronLeft, ChevronRight } from 'lucide-react';
import { formatMonthLabel, getCurrentMonth, shiftMonth } from '@shared/dates';

interface MonthPickerProps {
  value: string;
  onChange: (month: string) => void;
}

export function MonthPicker({ value, onChange }: MonthPickerProps) {
  const currentMonth = getCurrentMonth();
  const isCurrent = value === currentMonth;

  return (
    <div className="inline-flex items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--surface)] p-1 shadow-[var(--shadow-sm)]">
      <button
        type="button"
        onClick={() => onChange(shiftMonth(value, -1))}
        className="flex h-7 w-7 items-center justify-center rounded-md text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
        aria-label="Previous month"
      >
        <ChevronLeft className="h-4 w-4" strokeWidth={1.6} />
      </button>

      <label className="relative flex cursor-pointer items-center px-2.5 py-1 text-sm font-medium text-[var(--text-primary)] select-none">
        <span>{formatMonthLabel(value)}</span>
        <input
          type="month"
          value={value}
          onChange={(e) => {
            if (e.target.value) onChange(e.target.value);
          }}
          className="absolute inset-0 cursor-pointer opacity-0"
          aria-label="Select month"
        />
      </label>

      <button
        type="button"
        onClick={() => onChange(shiftMonth(value, 1))}
        className="flex h-7 w-7 items-center justify-center rounded-md text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
        aria-label="Next month"
      >
        <ChevronRight className="h-4 w-4" strokeWidth={1.6} />
      </button>

      {!isCurrent && (
        <button
          type="button"
          onClick={() => onChange(currentMonth)}
          className="ml-0.5 rounded-md px-2 py-1 text-xs font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
        >
          Today
        </button>
      )}
    </div>
  );
}
