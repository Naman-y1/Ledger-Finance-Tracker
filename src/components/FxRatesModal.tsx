import React, { useCallback, useEffect, useState } from 'react';
import { ArrowRightLeft, Plus, Trash2 } from 'lucide-react';
import type { FxRateSnapshot, SupportedCurrency } from '@shared/types';
import { getTodayDate } from '@shared/dates';
import {
  SUPPORTED_CURRENCIES,
  microsToRateString,
  parseRateToMicros,
} from '@shared/money';
import { api, ApiError } from '../lib/api';
import { useLedger } from '../lib/ledgerContext';
import { useToast } from '../lib/toast';
import { Modal } from './ui/Modal';

interface FxRatesModalProps {
  open: boolean;
  onClose: () => void;
}

export function FxRatesModal({ open, onClose }: FxRatesModalProps) {
  const { currency: workspaceCurrency, formatDate, bumpRevision } = useLedger();
  const toast = useToast();

  const [rates, setRates] = useState<FxRateSnapshot[]>([]);
  const [loading, setLoading] = useState(false);

  const [fromCur, setFromCur] = useState<SupportedCurrency>('USD');
  const [toCur, setToCur] = useState<SupportedCurrency>(workspaceCurrency);
  const [rateInput, setRateInput] = useState('136.50');
  const [effectiveDate, setEffectiveDate] = useState(getTodayDate());
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setToCur(workspaceCurrency);
    setFromCur(workspaceCurrency === 'USD' ? 'NPR' : 'USD');
  }, [workspaceCurrency]);

  const loadRates = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.getFxRates();
      setRates(res.items);
    } catch {
      toast.error('Could not load FX rate snapshots');
    } finally {
      setLoading(false);
    }
  }, [toast]);

  useEffect(() => {
    if (open) void loadRates();
  }, [open, loadRates]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (fromCur === toCur) {
      toast.error('From and To currencies must be different');
      return;
    }
    const micros = parseRateToMicros(rateInput);
    if (!micros) {
      toast.error('Enter a valid positive exchange rate (e.g. 136.50)');
      return;
    }
    setSaving(true);
    try {
      await api.upsertFxRate({
        from_currency: fromCur,
        to_currency: toCur,
        rate_micros: micros,
        effective_date: effectiveDate,
      });
      await loadRates();
      bumpRevision();
      toast.success(`Saved rate: 1 ${fromCur} = ${microsToRateString(micros)} ${toCur}`);
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'Could not save FX rate');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (id: string) => {
    try {
      await api.deleteFxRate(id);
      setRates((prev) => prev.filter((r) => r.id !== id));
      bumpRevision();
      toast.success('FX rate snapshot removed');
    } catch {
      toast.error('Could not delete FX rate');
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Multi-currency FX snapshots"
      subtitle="Convert foreign-currency accounts into your workspace total without mutating historical entries"
      maxWidthClass="max-w-xl"
    >
      <div className="space-y-5">
        <form
          onSubmit={handleSave}
          className="rounded-xl border border-[var(--border)] bg-[var(--surface-subtle)] p-4 space-y-3"
        >
          <div className="flex items-center gap-2 text-xs font-semibold text-[var(--text-primary)]">
            <ArrowRightLeft className="h-3.5 w-3.5 text-[var(--text-secondary)]" strokeWidth={1.6} />
            <span>Add or update dated rate</span>
          </div>

          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
            <div>
              <label className="block text-[11px] text-[var(--text-muted)] mb-1">1 unit of</label>
              <select
                value={fromCur}
                onChange={(e) => setFromCur(e.target.value as SupportedCurrency)}
                className="font-mono-num h-8 w-full rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-2 text-xs"
              >
                {SUPPORTED_CURRENCIES.map((c) => (
                  <option key={c.code} value={c.code}>
                    {c.code}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-[11px] text-[var(--text-muted)] mb-1">Equals</label>
              <input
                type="text"
                inputMode="decimal"
                placeholder="136.50"
                value={rateInput}
                onChange={(e) => setRateInput(e.target.value)}
                className="font-mono-num h-8 w-full rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-2 text-xs"
              />
            </div>

            <div>
              <label className="block text-[11px] text-[var(--text-muted)] mb-1">Target</label>
              <select
                value={toCur}
                onChange={(e) => setToCur(e.target.value as SupportedCurrency)}
                className="font-mono-num h-8 w-full rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-2 text-xs"
              >
                {SUPPORTED_CURRENCIES.map((c) => (
                  <option key={c.code} value={c.code}>
                    {c.code}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-[11px] text-[var(--text-muted)] mb-1">Effective date</label>
              <input
                type="date"
                value={effectiveDate}
                onChange={(e) => setEffectiveDate(e.target.value)}
                className="font-mono-num h-8 w-full rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-2 text-xs"
              />
            </div>
          </div>

          <div className="flex justify-end">
            <button
              type="submit"
              disabled={saving}
              className="inline-flex h-8 items-center gap-1 rounded-lg bg-[var(--btn-primary-bg)] px-3 text-xs font-medium text-[var(--btn-primary-text)] hover:bg-[var(--btn-primary-hover)] disabled:opacity-50"
            >
              <Plus className="h-3.5 w-3.5" strokeWidth={1.75} />
              <span>Save snapshot</span>
            </button>
          </div>
        </form>

        {loading ? (
          <p className="py-6 text-center text-xs text-[var(--text-muted)]">Loading rates...</p>
        ) : rates.length === 0 ? (
          <p className="py-6 text-center text-xs text-[var(--text-muted)]">
            No custom snapshots yet. Built-in reference rates are used until you save a dated snapshot.
          </p>
        ) : (
          <div className="max-h-64 overflow-y-auto divide-y divide-[var(--border)] rounded-xl border border-[var(--border)]">
            {rates.map((r) => (
              <div
                key={r.id}
                className="flex items-center justify-between gap-3 bg-[var(--surface)] px-4 py-2.5 text-xs"
              >
                <div className="font-mono-num font-medium text-[var(--text-primary)]">
                  1 {r.from_currency} = {microsToRateString(r.rate_micros)} {r.to_currency}
                </div>
                <div className="flex items-center gap-3">
                  <span className="font-mono-num text-[var(--text-muted)]">
                    {formatDate(r.effective_date)}
                  </span>
                  <button
                    type="button"
                    onClick={() => void handleDelete(r.id)}
                    className="rounded-md p-1 text-[var(--text-muted)] hover:bg-[var(--danger-bg)] hover:text-[var(--danger)]"
                    aria-label="Delete FX snapshot"
                  >
                    <Trash2 className="h-3.5 w-3.5" strokeWidth={1.6} />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </Modal>
  );
}
