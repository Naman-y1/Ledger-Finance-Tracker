import React, { useCallback, useEffect, useState } from 'react';
import {
  ArrowRight,
  CalendarClock,
  Check,
  Pause,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Repeat,
  SkipForward,
  Trash2,
} from 'lucide-react';
import type {
  PendingRecurringItem,
  RecurringFrequency,
  RecurringPostMode,
  RecurringRule,
  TransactionType,
} from '@shared/types';
import { getTodayDate } from '@shared/dates';
import { minorToInputString, parsePositiveMoneyToMinor } from '@shared/money';
import { api, ApiError } from '../lib/api';
import { useLedger } from '../lib/ledgerContext';
import { useToast } from '../lib/toast';
import { Modal } from '../components/ui/Modal';
import { EmptyState } from '../components/ui/EmptyState';
import { SkeletonBox } from '../components/ui/Skeleton';

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

function describeSchedule(rule: RecurringRule): string {
  const interval = rule.interval_count > 1 ? `Every ${rule.interval_count} ` : '';
  if (rule.frequency === 'daily') {
    return rule.interval_count > 1 ? `${interval}days` : 'Daily';
  }
  if (rule.frequency === 'weekly') {
    const day = rule.day_of_week !== null ? ` (${WEEKDAYS[rule.day_of_week]})` : '';
    return `${rule.interval_count > 1 ? `${interval}weeks` : 'Weekly'}${day}`;
  }
  if (rule.is_last_day_of_month) {
    return `${rule.interval_count > 1 ? `${interval}months` : 'Monthly'} · Last day`;
  }
  const dom = rule.day_of_month ?? Number(rule.start_date.slice(8, 10));
  return `${rule.interval_count > 1 ? `${interval}months` : 'Monthly'} · Day ${dom}`;
}

export function RecurringPage() {
  const {
    activeAccounts,
    accounts,
    categories,
    currency: workspaceCurrency,
    formatMoney,
    formatDate,
    revision,
    bumpRevision,
  } = useLedger();
  const toast = useToast();

  const [rules, setRules] = useState<RecurringRule[]>([]);
  const [pending, setPending] = useState<PendingRecurringItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [running, setRunning] = useState(false);

  // Per-pending override drafts
  const [pendingDrafts, setPendingDrafts] = useState<
    Record<string, { amount: string; date: string }>
  >({});
  const [busyPendingId, setBusyPendingId] = useState<string | null>(null);

  // Create / Edit modal state
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<RecurringRule | null>(null);
  const [name, setName] = useState('');
  const [type, setType] = useState<TransactionType>('expense');
  const [accountId, setAccountId] = useState('');
  const [toAccountId, setToAccountId] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [amountInput, setAmountInput] = useState('');
  const [merchant, setMerchant] = useState('');
  const [note, setNote] = useState('');
  const [frequency, setFrequency] = useState<RecurringFrequency>('monthly');
  const [intervalCount, setIntervalCount] = useState('1');
  const [dayOfMonth, setDayOfMonth] = useState('1');
  const [isLastDay, setIsLastDay] = useState(false);
  const [dayOfWeek, setDayOfWeek] = useState('1');
  const [startDate, setStartDate] = useState(getTodayDate());
  const [endDate, setEndDate] = useState('');
  const [postMode, setPostMode] = useState<RecurringPostMode>('review');
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState('');

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.getRecurring();
      setRules(res.rules);
      setPending(res.pending);
      const drafts: Record<string, { amount: string; date: string }> = {};
      for (const item of res.pending) {
        drafts[item.id] = {
          amount: minorToInputString(item.amount_minor),
          date: item.due_date,
        };
      }
      setPendingDrafts(drafts);
    } catch {
      toast.error('Could not load recurring schedules');
    } finally {
      setLoading(false);
    }
  }, [toast]);

  useEffect(() => {
    void loadData();
  }, [loadData, revision]);

  const handleRunNow = async () => {
    setRunning(true);
    try {
      const res = await api.runRecurring();
      setRules(res.rules);
      setPending(res.pending);
      if (res.autoPosted > 0 || res.queuedForReview > 0) {
        bumpRevision();
        toast.success(
          `Processed due items: ${res.autoPosted} posted, ${res.queuedForReview} queued for review`
        );
      } else {
        toast.info('All recurring schedules are up to date');
      }
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'Failed to process schedules');
    } finally {
      setRunning(false);
    }
  };

  const openCreate = () => {
    setEditing(null);
    setName('');
    setType('expense');
    const firstAcc = activeAccounts[0]?.id ?? '';
    const secondAcc = activeAccounts.find((a) => a.id !== firstAcc)?.id ?? '';
    setAccountId(firstAcc);
    setToAccountId(secondAcc);
    setCategoryId('');
    setAmountInput('');
    setMerchant('');
    setNote('');
    setFrequency('monthly');
    setIntervalCount('1');
    setDayOfMonth(String(Number(getTodayDate().slice(8, 10))));
    setIsLastDay(false);
    setDayOfWeek('1');
    setStartDate(getTodayDate());
    setEndDate('');
    setPostMode('review');
    setFormError('');
    setModalOpen(true);
  };

  const openEdit = (rule: RecurringRule) => {
    setEditing(rule);
    setName(rule.name);
    setType(rule.type);
    setAccountId(rule.account_id);
    setToAccountId(rule.to_account_id ?? '');
    setCategoryId(rule.category_id ?? '');
    setAmountInput(minorToInputString(rule.amount_minor));
    setMerchant(rule.merchant);
    setNote(rule.note);
    setFrequency(rule.frequency);
    setIntervalCount(String(rule.interval_count));
    setDayOfMonth(String(rule.day_of_month ?? 1));
    setIsLastDay(rule.is_last_day_of_month);
    setDayOfWeek(String(rule.day_of_week ?? 1));
    setStartDate(rule.start_date);
    setEndDate(rule.end_date ?? '');
    setPostMode(rule.post_mode);
    setFormError('');
    setModalOpen(true);
  };

  const handleSaveRule = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError('');
    const minor = parsePositiveMoneyToMinor(amountInput);
    if (!name.trim()) {
      setFormError('Rule name is required');
      return;
    }
    if (!minor) {
      setFormError('Enter an amount greater than 0');
      return;
    }
    if (!accountId) {
      setFormError('Select an account');
      return;
    }
    if (type === 'transfer' && (!toAccountId || toAccountId === accountId)) {
      setFormError('Select a different destination account for recurring transfers');
      return;
    }

    setSaving(true);
    try {
      if (editing) {
        await api.updateRecurringRule(editing.id, {
          name: name.trim(),
          amount_minor: minor,
          merchant: merchant.trim() || name.trim(),
          note: note.trim(),
          category_id: type === 'transfer' ? null : categoryId || null,
          post_mode: postMode,
          end_date: endDate || null,
        });
        toast.success(`Updated "${name.trim()}"`);
      } else {
        await api.createRecurringRule({
          name: name.trim(),
          type,
          account_id: accountId,
          to_account_id: type === 'transfer' ? toAccountId : null,
          category_id: type === 'transfer' ? null : categoryId || null,
          amount_minor: minor,
          merchant: merchant.trim() || name.trim(),
          note: note.trim(),
          frequency,
          interval_count: Math.max(1, Number(intervalCount) || 1),
          day_of_month: frequency === 'monthly' && !isLastDay ? Number(dayOfMonth) || 1 : null,
          is_last_day_of_month: frequency === 'monthly' ? isLastDay : false,
          day_of_week: frequency === 'weekly' ? Number(dayOfWeek) : null,
          start_date: startDate,
          end_date: endDate || null,
          post_mode: postMode,
          is_active: true,
        });
        toast.success(`Created recurring rule "${name.trim()}"`);
      }
      setModalOpen(false);
      bumpRevision();
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : 'Could not save rule';
      setFormError(msg);
      toast.error(msg);
    } finally {
      setSaving(false);
    }
  };

  const handleToggleActive = async (rule: RecurringRule) => {
    try {
      await api.updateRecurringRule(rule.id, { is_active: !rule.is_active });
      toast.success(rule.is_active ? `Paused "${rule.name}"` : `Resumed "${rule.name}"`);
      bumpRevision();
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'Update failed');
    }
  };

  const handleDeleteRule = async (rule: RecurringRule) => {
    try {
      await api.deleteRecurringRule(rule.id);
      toast.success(`Deleted "${rule.name}"`);
      bumpRevision();
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'Delete failed');
    }
  };

  const handleApprovePending = async (item: PendingRecurringItem) => {
    const draft = pendingDrafts[item.id];
    const minor = draft ? parsePositiveMoneyToMinor(draft.amount) : item.amount_minor;
    if (!minor) {
      toast.error('Amount must be greater than 0');
      return;
    }
    setBusyPendingId(item.id);
    try {
      await api.approvePendingRecurring(item.id, {
        amount_minor: minor,
        date: draft?.date || item.due_date,
      });
      toast.success(`Posted "${item.rule_name}" to ledger`);
      bumpRevision();
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'Could not approve item');
    } finally {
      setBusyPendingId(null);
    }
  };

  const handleSkipPending = async (item: PendingRecurringItem) => {
    setBusyPendingId(item.id);
    try {
      await api.skipPendingRecurring(item.id);
      toast.info(`Skipped "${item.rule_name}" for ${formatDate(item.due_date)}`);
      bumpRevision();
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'Could not skip item');
    } finally {
      setBusyPendingId(null);
    }
  };

  const selectableAccounts = editing ? accounts : activeAccounts;
  const filteredCategories = categories.filter((c) => c.type === type);

  return (
    <div className="space-y-6 animate-fade-rise">
      {/* Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-[var(--text-primary)]">
            Recurring & bills
          </h1>
          <p className="mt-0.5 text-sm text-[var(--text-secondary)]">
            Automate rent, SIPs, internet, salaries, and recurring transfers with optional review
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={running}
            onClick={() => void handleRunNow()}
            className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-3 text-xs font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--surface-hover)] disabled:opacity-50"
          >
            <RefreshCw className="h-3.5 w-3.5 text-[var(--text-secondary)]" strokeWidth={1.6} />
            <span>{running ? 'Checking...' : 'Check due items'}</span>
          </button>
          <button
            type="button"
            onClick={openCreate}
            disabled={activeAccounts.length === 0}
            className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[var(--btn-primary-bg)] px-3.5 text-sm font-medium text-[var(--btn-primary-text)] transition-colors hover:bg-[var(--btn-primary-hover)] disabled:opacity-45"
          >
            <Plus className="h-4 w-4" strokeWidth={1.75} />
            <span>New rule</span>
          </button>
        </div>
      </div>

      {/* Pending Review Inbox */}
      <section className="rounded-xl border border-[var(--border)] bg-[var(--surface)] shadow-[var(--shadow-sm)] overflow-hidden">
        <div className="flex items-center justify-between gap-3 border-b border-[var(--border)] px-5 py-4">
          <div className="flex items-center gap-2.5">
            <CalendarClock className="h-4 w-4 text-[var(--text-secondary)]" strokeWidth={1.6} />
            <div>
              <h2 className="text-sm font-semibold text-[var(--text-primary)]">
                Pending review inbox
              </h2>
              <p className="text-xs text-[var(--text-muted)]">
                Verify actual bill amounts before posting them to your ledger
              </p>
            </div>
          </div>
          <span className="font-mono-num rounded-md border border-[var(--border)] bg-[var(--surface-subtle)] px-2 py-0.5 text-xs font-medium text-[var(--text-primary)]">
            {pending.length} pending
          </span>
        </div>

        {loading && rules.length === 0 ? (
          <div className="p-5 space-y-3">
            <SkeletonBox className="h-14 w-full" />
          </div>
        ) : pending.length === 0 ? (
          <div className="px-5 py-6 text-xs text-[var(--text-muted)]">
            No bills waiting for approval. Rules set to &ldquo;Pending review&rdquo; appear here when due.
          </div>
        ) : (
          <div className="divide-y divide-[var(--border)]">
            {pending.map((item) => {
              const draft = pendingDrafts[item.id] ?? {
                amount: minorToInputString(item.amount_minor),
                date: item.due_date,
              };
              const isBusy = busyPendingId === item.id;
              return (
                <div
                  key={item.id}
                  className="flex flex-col gap-3 px-5 py-4 md:flex-row md:items-center md:justify-between"
                >
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-medium text-[var(--text-primary)]">
                        {item.rule_name}
                      </span>
                      <span className="rounded bg-[var(--surface-subtle)] border border-[var(--border)] px-1.5 py-0.5 text-[10px] capitalize text-[var(--text-secondary)]">
                        {item.type}
                      </span>
                    </div>
                    <p className="text-xs text-[var(--text-muted)]">
                      {item.account_name}
                      {item.to_account_name ? ` → ${item.to_account_name}` : ''}
                      {item.category_name ? ` · ${item.category_name}` : ''}
                      {' · Due '}
                      <span className="font-mono-num">{formatDate(item.due_date)}</span>
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      type="date"
                      value={draft.date}
                      onChange={(e) =>
                        setPendingDrafts((prev) => ({
                          ...prev,
                          [item.id]: { ...draft, date: e.target.value },
                        }))
                      }
                      aria-label="Posting date"
                      className="font-mono-num h-8 rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-2 text-xs text-[var(--text-primary)]"
                    />
                    <input
                      type="text"
                      inputMode="decimal"
                      value={draft.amount}
                      onChange={(e) =>
                        setPendingDrafts((prev) => ({
                          ...prev,
                          [item.id]: { ...draft, amount: e.target.value },
                        }))
                      }
                      aria-label="Actual amount"
                      className="font-mono-num h-8 w-28 rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-2.5 text-right text-xs text-[var(--text-primary)]"
                    />
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => void handleApprovePending(item)}
                      className="inline-flex h-8 items-center gap-1 rounded-lg bg-[var(--btn-primary-bg)] px-3 text-xs font-medium text-[var(--btn-primary-text)] hover:bg-[var(--btn-primary-hover)] disabled:opacity-50"
                    >
                      <Check className="h-3.5 w-3.5" strokeWidth={1.75} />
                      <span>Approve & post</span>
                    </button>
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => void handleSkipPending(item)}
                      className="inline-flex h-8 items-center gap-1 rounded-lg border border-[var(--border-strong)] px-2.5 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] disabled:opacity-50"
                    >
                      <SkipForward className="h-3.5 w-3.5" strokeWidth={1.6} />
                      <span>Skip</span>
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Rules List */}
      {loading && rules.length === 0 ? (
        <div className="space-y-3">
          {[0, 1, 2].map((i) => (
            <SkeletonBox key={i} className="h-20 w-full" />
          ))}
        </div>
      ) : rules.length > 0 ? (
        <section className="rounded-xl border border-[var(--border)] bg-[var(--surface)] shadow-[var(--shadow-sm)] overflow-hidden">
          <div className="border-b border-[var(--border)] px-5 py-4">
            <h2 className="text-sm font-semibold text-[var(--text-primary)]">
              Scheduled rules ({rules.length})
            </h2>
          </div>
          <div className="divide-y divide-[var(--border)]">
            {rules.map((rule) => (
              <div
                key={rule.id}
                className={`flex flex-col gap-3 px-5 py-4 sm:flex-row sm:items-center sm:justify-between ${
                  !rule.is_active ? 'opacity-65' : ''
                }`}
              >
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-semibold text-[var(--text-primary)]">
                      {rule.name}
                    </span>
                    <span className="rounded bg-[var(--surface-subtle)] border border-[var(--border)] px-1.5 py-0.5 text-[11px] text-[var(--text-secondary)]">
                      {describeSchedule(rule)}
                    </span>
                    <span
                      className={`rounded px-1.5 py-0.5 text-[11px] font-medium ${
                        rule.post_mode === 'auto'
                          ? 'bg-[var(--positive-bg)] text-[var(--positive)]'
                          : 'bg-[var(--warning-bg)] text-[var(--warning)]'
                      }`}
                    >
                      {rule.post_mode === 'auto' ? 'Auto-post' : 'Review inbox'}
                    </span>
                    {!rule.is_active && (
                      <span className="rounded bg-[var(--surface-subtle)] px-1.5 py-0.5 text-[11px] text-[var(--text-muted)]">
                        Paused
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-[var(--text-muted)] flex flex-wrap items-center gap-1.5">
                    <span>{rule.account_name}</span>
                    {rule.type === 'transfer' && rule.to_account_name && (
                      <>
                        <ArrowRight className="h-3 w-3" strokeWidth={1.6} />
                        <span>{rule.to_account_name}</span>
                      </>
                    )}
                    {rule.category_name && <span>· {rule.category_name}</span>}
                    <span>
                      · Next due{' '}
                      <span className="font-mono-num text-[var(--text-secondary)]">
                        {formatDate(rule.next_due_date)}
                      </span>
                    </span>
                  </p>
                </div>

                <div className="flex items-center justify-between sm:justify-end gap-4">
                  <span
                    className={`font-mono-num text-sm font-semibold ${
                      rule.type === 'income'
                        ? 'text-[var(--positive)]'
                        : rule.type === 'transfer'
                          ? 'text-[var(--transfer)]'
                          : 'text-[var(--text-primary)]'
                    }`}
                  >
                    {formatMoney(
                      rule.type === 'expense' ? -rule.amount_minor : rule.amount_minor,
                      rule.account_currency ?? workspaceCurrency,
                      { showPlus: rule.type === 'income' }
                    )}
                  </span>

                  <div className="inline-flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => void handleToggleActive(rule)}
                      className="rounded-md p-1.5 text-[var(--text-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
                      title={rule.is_active ? 'Pause rule' : 'Resume rule'}
                    >
                      {rule.is_active ? (
                        <Pause className="h-3.5 w-3.5" strokeWidth={1.6} />
                      ) : (
                        <Play className="h-3.5 w-3.5" strokeWidth={1.6} />
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={() => openEdit(rule)}
                      className="rounded-md p-1.5 text-[var(--text-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
                      title="Edit rule"
                    >
                      <Pencil className="h-3.5 w-3.5" strokeWidth={1.6} />
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDeleteRule(rule)}
                      className="rounded-md p-1.5 text-[var(--text-muted)] hover:bg-[var(--danger-bg)] hover:text-[var(--danger)]"
                      title="Delete rule"
                    >
                      <Trash2 className="h-3.5 w-3.5" strokeWidth={1.6} />
                    </button>
                  </div>
                </div>
              </div>
            ))}
          </div>
        </section>
      ) : (
        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)]">
          <EmptyState
            icon={Repeat}
            title="No recurring schedules yet"
            description="Add monthly bills, salary deposits, SIPs, or automatic transfers to forecast cash flow."
            action={
              <button
                type="button"
                disabled={activeAccounts.length === 0}
                onClick={openCreate}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[var(--btn-primary-bg)] px-4 text-sm font-medium text-[var(--btn-primary-text)] disabled:opacity-45"
              >
                <Plus className="h-4 w-4" strokeWidth={1.75} />
                <span>Create first rule</span>
              </button>
            }
          />
        </div>
      )}

      {/* Create / Edit Rule Modal */}
      <Modal
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        title={editing ? 'Edit recurring rule' : 'New recurring rule'}
        subtitle="Supports fixed bills, salaries, last-day-of-month schedules, and recurring transfers"
        maxWidthClass="max-w-xl"
      >
        <form onSubmit={handleSaveRule} className="space-y-4">
          {!editing && (
            <div className="grid grid-cols-3 gap-1 rounded-lg border border-[var(--border)] bg-[var(--surface-subtle)] p-1">
              {(['expense', 'income', 'transfer'] as const).map((t) => (
                <button
                  key={t}
                  type="button"
                  onClick={() => {
                    setType(t);
                    if (t === 'transfer') setCategoryId('');
                  }}
                  className={`h-8 rounded-md text-xs font-medium capitalize transition-colors ${
                    type === t
                      ? 'bg-[var(--surface)] text-[var(--text-primary)] border border-[var(--border)] shadow-[var(--shadow-sm)]'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  {t}
                </button>
              ))}
            </div>
          )}

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                Rule name
              </label>
              <input
                type="text"
                autoFocus
                placeholder="WorldLink Internet or Monthly SIP"
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="h-9 w-full rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-3 text-sm"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                Amount ({workspaceCurrency})
              </label>
              <input
                type="text"
                inputMode="decimal"
                placeholder="0.00"
                value={amountInput}
                onChange={(e) => setAmountInput(e.target.value)}
                className="font-mono-num h-9 w-full rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-3 text-sm"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                {type === 'transfer' ? 'From account' : 'Account'}
              </label>
              <select
                value={accountId}
                disabled={Boolean(editing)}
                onChange={(e) => setAccountId(e.target.value)}
                className="h-9 w-full rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-2.5 text-sm disabled:opacity-60"
              >
                <option value="">Select account</option>
                {selectableAccounts.map((acc) => (
                  <option key={acc.id} value={acc.id}>
                    {acc.name} ({acc.currency})
                  </option>
                ))}
              </select>
            </div>

            {type === 'transfer' ? (
              <div>
                <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                  To account
                </label>
                <select
                  value={toAccountId}
                  disabled={Boolean(editing)}
                  onChange={(e) => setToAccountId(e.target.value)}
                  className="h-9 w-full rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-2.5 text-sm disabled:opacity-60"
                >
                  <option value="">Select destination</option>
                  {selectableAccounts.map((acc) => (
                    <option key={acc.id} value={acc.id}>
                      {acc.name} ({acc.currency})
                    </option>
                  ))}
                </select>
              </div>
            ) : (
              <div>
                <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                  Category
                </label>
                <select
                  value={categoryId}
                  onChange={(e) => setCategoryId(e.target.value)}
                  className="h-9 w-full rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-2.5 text-sm"
                >
                  <option value="">Uncategorized</option>
                  {filteredCategories.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>

          {!editing && (
            <div className="rounded-xl border border-[var(--border)] bg-[var(--surface-subtle)] p-3.5 space-y-3">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div>
                  <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                    Frequency
                  </label>
                  <select
                    value={frequency}
                    onChange={(e) => setFrequency(e.target.value as RecurringFrequency)}
                    className="h-9 w-full rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-2.5 text-xs"
                  >
                    <option value="monthly">Monthly</option>
                    <option value="weekly">Weekly</option>
                    <option value="daily">Daily</option>
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                    Repeat every
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={24}
                    value={intervalCount}
                    onChange={(e) => setIntervalCount(e.target.value)}
                    className="font-mono-num h-9 w-full rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-2.5 text-xs"
                  />
                </div>

                {frequency === 'monthly' && !isLastDay && (
                  <div>
                    <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                      Day of month (1–31)
                    </label>
                    <input
                      type="number"
                      min={1}
                      max={31}
                      value={dayOfMonth}
                      onChange={(e) => setDayOfMonth(e.target.value)}
                      className="font-mono-num h-9 w-full rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-2.5 text-xs"
                    />
                  </div>
                )}

                {frequency === 'weekly' && (
                  <div>
                    <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                      Weekday
                    </label>
                    <select
                      value={dayOfWeek}
                      onChange={(e) => setDayOfWeek(e.target.value)}
                      className="h-9 w-full rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-2.5 text-xs"
                    >
                      {WEEKDAYS.map((d, idx) => (
                        <option key={d} value={idx}>
                          {d}
                        </option>
                      ))}
                    </select>
                  </div>
                )}
              </div>

              {frequency === 'monthly' && (
                <label className="flex items-center gap-2 text-xs text-[var(--text-secondary)] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={isLastDay}
                    onChange={(e) => setIsLastDay(e.target.checked)}
                    className="h-3.5 w-3.5 rounded accent-[var(--accent)]"
                  />
                  <span>Run on the last day of every month (handles 28/29/30/31 automatically)</span>
                </label>
              )}

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                    Start date
                  </label>
                  <input
                    type="date"
                    value={startDate}
                    onChange={(e) => setStartDate(e.target.value)}
                    className="font-mono-num h-9 w-full rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-2.5 text-xs"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                    End date (optional)
                  </label>
                  <input
                    type="date"
                    value={endDate}
                    onChange={(e) => setEndDate(e.target.value)}
                    className="font-mono-num h-9 w-full rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-2.5 text-xs"
                  />
                </div>
              </div>
            </div>
          )}

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                Posting mode
              </label>
              <select
                value={postMode}
                onChange={(e) => setPostMode(e.target.value as RecurringPostMode)}
                className="h-9 w-full rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-2.5 text-xs"
              >
                <option value="review">Queue in Pending review inbox (recommended)</option>
                <option value="auto">Auto-post directly to ledger when due</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                Merchant label
              </label>
              <input
                type="text"
                placeholder="Defaults to rule name"
                value={merchant}
                onChange={(e) => setMerchant(e.target.value)}
                className="h-9 w-full rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-3 text-xs"
              />
            </div>
          </div>

          {formError && (
            <p className="rounded-lg bg-[var(--danger-bg)] px-3 py-2 text-xs text-[var(--danger)]">
              {formError}
            </p>
          )}

          <div className="flex justify-end gap-2 pt-2 border-t border-[var(--border)]">
            <button
              type="button"
              onClick={() => setModalOpen(false)}
              className="h-9 rounded-lg border border-[var(--border-strong)] px-4 text-sm font-medium text-[var(--text-secondary)] hover:bg-[var(--surface-hover)]"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="h-9 rounded-lg bg-[var(--btn-primary-bg)] px-4 text-sm font-medium text-[var(--btn-primary-text)] hover:bg-[var(--btn-primary-hover)] disabled:opacity-50"
            >
              {saving ? 'Saving...' : editing ? 'Save changes' : 'Create rule'}
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
