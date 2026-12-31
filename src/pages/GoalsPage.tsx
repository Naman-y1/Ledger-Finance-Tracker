import React, { useCallback, useEffect, useState } from 'react';
import {
  Calendar,
  CheckCircle2,
  Link2,
  Minus,
  Pencil,
  Plus,
  Target,
  Trash2,
} from 'lucide-react';
import type { SavingsGoal } from '@shared/types';
import {
  minorToInputString,
  parseMoneyToMinor,
  parsePositiveMoneyToMinor,
} from '@shared/money';
import { api, ApiError } from '../lib/api';
import { useLedger } from '../lib/ledgerContext';
import { useToast } from '../lib/toast';
import { Modal } from '../components/ui/Modal';
import { EmptyState } from '../components/ui/EmptyState';
import { KpiGridSkeleton, SkeletonBox } from '../components/ui/Skeleton';

const GOAL_COLORS = [
  '#166534',
  '#0f766e',
  '#1d4ed8',
  '#9333ea',
  '#b45309',
  '#be123c',
  '#3f3f46',
];

export function GoalsPage() {
  const {
    activeAccounts,
    currency: workspaceCurrency,
    formatMoney,
    formatDate,
    revision,
    bumpRevision,
  } = useLedger();
  const toast = useToast();

  const [goals, setGoals] = useState<SavingsGoal[]>([]);
  const [loading, setLoading] = useState(true);

  // Create / Edit Goal modal
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<SavingsGoal | null>(null);
  const [name, setName] = useState('');
  const [targetInput, setTargetInput] = useState('');
  const [savedInput, setSavedInput] = useState('0.00');
  const [deadline, setDeadline] = useState('');
  const [linkedAccountId, setLinkedAccountId] = useState('');
  const [color, setColor] = useState(GOAL_COLORS[0]);
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState('');

  // Virtual bucket contribution modal
  const [contribGoal, setContribGoal] = useState<SavingsGoal | null>(null);
  const [contribDir, setContribDir] = useState<'add' | 'withdraw'>('add');
  const [contribAmount, setContribAmount] = useState('');
  const [contributing, setContributing] = useState(false);

  const loadGoals = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.getGoals();
      setGoals(res.items);
    } catch {
      toast.error('Could not load savings goals');
    } finally {
      setLoading(false);
    }
  }, [toast]);

  useEffect(() => {
    void loadGoals();
  }, [loadGoals, revision]);

  const openCreate = () => {
    setEditing(null);
    setName('');
    setTargetInput('');
    setSavedInput('0.00');
    setDeadline('');
    setLinkedAccountId('');
    setColor(GOAL_COLORS[0]);
    setNote('');
    setFormError('');
    setModalOpen(true);
  };

  const openEdit = (g: SavingsGoal) => {
    setEditing(g);
    setName(g.name);
    setTargetInput(minorToInputString(g.target_minor));
    setSavedInput(minorToInputString(g.saved_minor));
    setDeadline(g.deadline_date ?? '');
    setLinkedAccountId(g.linked_account_id ?? '');
    setColor(g.color);
    setNote(g.note);
    setFormError('');
    setModalOpen(true);
  };

  const handleSaveGoal = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError('');
    if (!name.trim()) {
      setFormError('Goal name is required');
      return;
    }
    const targetMinor = parsePositiveMoneyToMinor(targetInput);
    if (!targetMinor) {
      setFormError('Enter a target amount greater than 0');
      return;
    }
    const parsedSaved = parseMoneyToMinor(savedInput || '0');
    if (!parsedSaved || parsedSaved.isNegative) {
      setFormError('Enter a valid non-negative saved amount');
      return;
    }

    setSaving(true);
    try {
      if (editing) {
        await api.updateGoal(editing.id, {
          name: name.trim(),
          target_minor: targetMinor,
          saved_minor: linkedAccountId ? editing.saved_minor : parsedSaved.minor,
          deadline_date: deadline || null,
          linked_account_id: linkedAccountId || null,
          color,
          note: note.trim(),
        });
        toast.success(`Updated "${name.trim()}"`);
      } else {
        await api.createGoal({
          name: name.trim(),
          target_minor: targetMinor,
          saved_minor: linkedAccountId ? 0 : parsedSaved.minor,
          deadline_date: deadline || null,
          linked_account_id: linkedAccountId || null,
          currency: workspaceCurrency,
          color,
          note: note.trim(),
        });
        toast.success(`Created goal "${name.trim()}"`);
      }
      setModalOpen(false);
      bumpRevision();
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : 'Could not save goal';
      setFormError(msg);
      toast.error(msg);
    } finally {
      setSaving(false);
    }
  };

  const handleContribute = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!contribGoal) return;
    const minor = parsePositiveMoneyToMinor(contribAmount);
    if (!minor) {
      toast.error('Enter an amount greater than 0');
      return;
    }
    setContributing(true);
    try {
      await api.contributeGoal(contribGoal.id, contribDir === 'add' ? minor : -minor);
      toast.success(
        contribDir === 'add'
          ? `Added ${formatMoney(minor, contribGoal.currency)} to "${contribGoal.name}"`
          : `Withdrew ${formatMoney(minor, contribGoal.currency)} from "${contribGoal.name}"`
      );
      setContribGoal(null);
      setContribAmount('');
      bumpRevision();
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'Could not update goal balance');
    } finally {
      setContributing(false);
    }
  };

  const handleDelete = async (g: SavingsGoal) => {
    try {
      await api.deleteGoal(g.id);
      toast.success(`Deleted "${g.name}"`);
      bumpRevision();
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'Could not delete goal');
    }
  };

  const totalSaved = goals.reduce((acc, g) => acc + g.effective_saved_minor, 0);
  const totalTarget = goals.reduce((acc, g) => acc + g.target_minor, 0);
  const totalRemaining = goals.reduce((acc, g) => acc + g.remaining_minor, 0);
  const completedCount = goals.filter((g) => g.is_completed || g.percent_complete >= 100).length;

  return (
    <div className="space-y-6 animate-fade-rise">
      {/* Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-[var(--text-primary)]">
            Savings goals
          </h1>
          <p className="mt-0.5 text-sm text-[var(--text-secondary)]">
            Track sinking funds, emergency reserves, and target milestones with required monthly savings
          </p>
        </div>

        <button
          type="button"
          onClick={openCreate}
          className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[var(--btn-primary-bg)] px-3.5 text-sm font-medium text-[var(--btn-primary-text)] transition-colors hover:bg-[var(--btn-primary-hover)] self-start"
        >
          <Plus className="h-4 w-4" strokeWidth={1.75} />
          <span>New goal</span>
        </button>
      </div>

      {/* Summary KPIs */}
      {loading && goals.length === 0 ? (
        <KpiGridSkeleton />
      ) : (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-5 shadow-[var(--shadow-sm)]">
            <p className="text-xs font-medium text-[var(--text-secondary)]">Total saved</p>
            <p className="font-mono-num mt-2 text-2xl font-semibold tracking-tight text-[var(--positive)]">
              {formatMoney(totalSaved, workspaceCurrency)}
            </p>
            <p className="mt-1 text-xs text-[var(--text-muted)]">Across all active goals</p>
          </div>
          <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-5 shadow-[var(--shadow-sm)]">
            <p className="text-xs font-medium text-[var(--text-secondary)]">Combined target</p>
            <p className="font-mono-num mt-2 text-2xl font-semibold tracking-tight text-[var(--text-primary)]">
              {formatMoney(totalTarget, workspaceCurrency)}
            </p>
            <p className="mt-1 text-xs text-[var(--text-muted)]">
              {goals.length} {goals.length === 1 ? 'goal' : 'goals'} tracked
            </p>
          </div>
          <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-5 shadow-[var(--shadow-sm)]">
            <p className="text-xs font-medium text-[var(--text-secondary)]">Remaining to save</p>
            <p className="font-mono-num mt-2 text-2xl font-semibold tracking-tight text-[var(--text-primary)]">
              {formatMoney(totalRemaining, workspaceCurrency)}
            </p>
            <p className="mt-1 text-xs text-[var(--text-muted)]">Still needed to hit 100%</p>
          </div>
          <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-5 shadow-[var(--shadow-sm)]">
            <p className="text-xs font-medium text-[var(--text-secondary)]">Goals reached</p>
            <p className="font-mono-num mt-2 text-2xl font-semibold tracking-tight text-[var(--text-primary)]">
              {completedCount} / {goals.length}
            </p>
            <p className="mt-1 text-xs text-[var(--text-muted)]">Targets fully funded</p>
          </div>
        </div>
      )}

      {/* Goals Grid */}
      {loading && goals.length === 0 ? (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          {[0, 1].map((i) => (
            <SkeletonBox key={i} className="h-48 w-full" />
          ))}
        </div>
      ) : goals.length > 0 ? (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          {goals.map((g) => {
            const reached = g.percent_complete >= 100;
            return (
              <div
                key={g.id}
                className="flex flex-col justify-between rounded-xl border border-[var(--border)] bg-[var(--surface)] p-5 shadow-[var(--shadow-sm)] space-y-4"
              >
                <div className="space-y-3">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0 space-y-1">
                      <div className="flex items-center gap-2">
                        <span
                          className="h-2.5 w-2.5 rounded-full shrink-0"
                          style={{ backgroundColor: g.color }}
                        />
                        <h2 className="truncate text-sm font-semibold text-[var(--text-primary)]">
                          {g.name}
                        </h2>
                        {reached && (
                          <CheckCircle2
                            className="h-4 w-4 shrink-0 text-[var(--positive)]"
                            strokeWidth={1.75}
                          />
                        )}
                      </div>
                      <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--text-muted)]">
                        {g.linked_account_name ? (
                          <span className="inline-flex items-center gap-1 rounded bg-[var(--surface-subtle)] border border-[var(--border)] px-1.5 py-0.5 text-[11px] text-[var(--text-secondary)]">
                            <Link2 className="h-3 w-3" strokeWidth={1.6} />
                            <span>Synced with {g.linked_account_name}</span>
                          </span>
                        ) : (
                          <span>Virtual bucket</span>
                        )}
                        {g.deadline_date && (
                          <span className="inline-flex items-center gap-1 font-mono-num">
                            <Calendar className="h-3 w-3" strokeWidth={1.6} />
                            <span>{formatDate(g.deadline_date)}</span>
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="inline-flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={() => openEdit(g)}
                        className="rounded-md p-1.5 text-[var(--text-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
                        aria-label={`Edit ${g.name}`}
                      >
                        <Pencil className="h-3.5 w-3.5" strokeWidth={1.6} />
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleDelete(g)}
                        className="rounded-md p-1.5 text-[var(--text-muted)] hover:bg-[var(--danger-bg)] hover:text-[var(--danger)]"
                        aria-label={`Delete ${g.name}`}
                      >
                        <Trash2 className="h-3.5 w-3.5" strokeWidth={1.6} />
                      </button>
                    </div>
                  </div>

                  {/* Progress bar */}
                  <div className="space-y-1.5">
                    <div className="flex items-baseline justify-between gap-2">
                      <span className="font-mono-num text-xl font-semibold text-[var(--text-primary)]">
                        {formatMoney(g.effective_saved_minor, g.currency)}
                      </span>
                      <span className="font-mono-num text-xs text-[var(--text-secondary)]">
                        of {formatMoney(g.target_minor, g.currency)} ({g.percent_complete.toFixed(1)}
                        %)
                      </span>
                    </div>
                    <div className="h-2 w-full overflow-hidden rounded-full bg-[var(--surface-subtle)] border border-[var(--border)]">
                      <div
                        className="h-full rounded-full transition-[width] duration-300"
                        style={{
                          width: `${Math.min(100, Math.max(0, g.percent_complete))}%`,
                          backgroundColor: reached ? 'var(--positive)' : g.color,
                        }}
                      />
                    </div>
                  </div>

                  {g.note && (
                    <p className="text-xs text-[var(--text-secondary)] line-clamp-2">{g.note}</p>
                  )}
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border)] pt-3 text-xs">
                  <div className="text-[var(--text-secondary)]">
                    {reached ? (
                      <span className="font-medium text-[var(--positive)]">Goal funded</span>
                    ) : g.required_monthly_minor !== null && g.months_remaining !== null ? (
                      <span>
                        Save{' '}
                        <strong className="font-mono-num text-[var(--text-primary)]">
                          {formatMoney(g.required_monthly_minor, g.currency)}/mo
                        </strong>{' '}
                        ({g.months_remaining}m left)
                      </span>
                    ) : (
                      <span>
                        <strong className="font-mono-num text-[var(--text-primary)]">
                          {formatMoney(g.remaining_minor, g.currency)}
                        </strong>{' '}
                        remaining
                      </span>
                    )}
                  </div>

                  {!g.linked_account_id && (
                    <div className="inline-flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => {
                          setContribGoal(g);
                          setContribDir('add');
                          setContribAmount('');
                        }}
                        className="inline-flex h-7 items-center gap-1 rounded-md border border-[var(--border-strong)] bg-[var(--surface)] px-2.5 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--surface-hover)]"
                      >
                        <Plus className="h-3 w-3" strokeWidth={1.75} />
                        <span>Add</span>
                      </button>
                      {g.saved_minor > 0 && (
                        <button
                          type="button"
                          onClick={() => {
                            setContribGoal(g);
                            setContribDir('withdraw');
                            setContribAmount('');
                          }}
                          className="inline-flex h-7 items-center gap-1 rounded-md border border-[var(--border)] px-2 text-xs text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
                        >
                          <Minus className="h-3 w-3" strokeWidth={1.75} />
                          <span>Withdraw</span>
                        </button>
                      )}
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)]">
          <EmptyState
            icon={Target}
            title="No savings goals yet"
            description="Create a virtual sinking fund or link an existing Savings account to track long-term targets."
            action={
              <button
                type="button"
                onClick={openCreate}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[var(--btn-primary-bg)] px-4 text-sm font-medium text-[var(--btn-primary-text)]"
              >
                <Plus className="h-4 w-4" strokeWidth={1.75} />
                <span>Create savings goal</span>
              </button>
            }
          />
        </div>
      )}

      {/* Create / Edit Goal Modal */}
      <Modal
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        title={editing ? 'Edit savings goal' : 'New savings goal'}
        subtitle="Link a Savings account for automatic live balance tracking, or use a virtual bucket"
      >
        <form onSubmit={handleSaveGoal} className="space-y-4">
          <div>
            <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
              Goal name
            </label>
            <input
              type="text"
              autoFocus
              placeholder="Emergency fund, Laptop, Trekking trip"
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="h-9 w-full rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-3 text-sm"
            />
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                Target amount ({workspaceCurrency})
              </label>
              <input
                type="text"
                inputMode="decimal"
                placeholder="100000.00"
                value={targetInput}
                onChange={(e) => setTargetInput(e.target.value)}
                className="font-mono-num h-9 w-full rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-3 text-sm"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                Target deadline (optional)
              </label>
              <input
                type="date"
                value={deadline}
                onChange={(e) => setDeadline(e.target.value)}
                className="font-mono-num h-9 w-full rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-3 text-sm"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                Link to account (optional)
              </label>
              <select
                value={linkedAccountId}
                onChange={(e) => setLinkedAccountId(e.target.value)}
                className="h-9 w-full rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-2.5 text-sm"
              >
                <option value="">Virtual bucket (manual balance)</option>
                {activeAccounts.map((acc) => (
                  <option key={acc.id} value={acc.id}>
                    {acc.name} ({acc.currency})
                  </option>
                ))}
              </select>
            </div>

            {!linkedAccountId && (
              <div>
                <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                  Already saved ({workspaceCurrency})
                </label>
                <input
                  type="text"
                  inputMode="decimal"
                  value={savedInput}
                  onChange={(e) => setSavedInput(e.target.value)}
                  className="font-mono-num h-9 w-full rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-3 text-sm"
                />
              </div>
            )}
          </div>

          <div>
            <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1.5">
              Color marker
            </label>
            <div className="flex items-center gap-2">
              {GOAL_COLORS.map((c) => (
                <button
                  key={c}
                  type="button"
                  onClick={() => setColor(c)}
                  className={`h-6 w-6 rounded-full border-2 transition-transform ${
                    color === c ? 'border-[var(--text-primary)] scale-110' : 'border-transparent'
                  }`}
                  style={{ backgroundColor: c }}
                  aria-label={`Select color ${c}`}
                />
              ))}
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
              Note (optional)
            </label>
            <input
              type="text"
              placeholder="6 months of living expenses"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              className="h-9 w-full rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-3 text-sm"
            />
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
              className="h-9 rounded-lg border border-[var(--border-strong)] px-4 text-sm font-medium text-[var(--text-secondary)]"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="h-9 rounded-lg bg-[var(--btn-primary-bg)] px-4 text-sm font-medium text-[var(--btn-primary-text)] hover:bg-[var(--btn-primary-hover)] disabled:opacity-50"
            >
              {saving ? 'Saving...' : editing ? 'Save changes' : 'Create goal'}
            </button>
          </div>
        </form>
      </Modal>

      {/* Contribute / Withdraw Modal */}
      <Modal
        open={Boolean(contribGoal)}
        onClose={() => setContribGoal(null)}
        title={
          contribGoal
            ? contribDir === 'add'
              ? `Add to ${contribGoal.name}`
              : `Withdraw from ${contribGoal.name}`
            : ''
        }
        maxWidthClass="max-w-sm"
      >
        {contribGoal && (
          <form onSubmit={handleContribute} className="space-y-4">
            <div>
              <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                Amount ({contribGoal.currency})
              </label>
              <input
                type="text"
                inputMode="decimal"
                autoFocus
                placeholder="0.00"
                value={contribAmount}
                onChange={(e) => setContribAmount(e.target.value)}
                className="font-mono-num h-10 w-full rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-3 text-sm"
              />
            </div>
            <div className="flex justify-end gap-2 pt-2 border-t border-[var(--border)]">
              <button
                type="button"
                onClick={() => setContribGoal(null)}
                className="h-9 rounded-lg border border-[var(--border-strong)] px-4 text-xs font-medium text-[var(--text-secondary)]"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={contributing}
                className="h-9 rounded-lg bg-[var(--btn-primary-bg)] px-4 text-xs font-medium text-[var(--btn-primary-text)] disabled:opacity-50"
              >
                {contributing ? 'Updating...' : contribDir === 'add' ? 'Add funds' : 'Withdraw'}
              </button>
            </div>
          </form>
        )}
      </Modal>
    </div>
  );
}
