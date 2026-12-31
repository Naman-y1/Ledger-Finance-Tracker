import React, { useCallback, useEffect, useState } from 'react';
import { Plus, Sparkles, Trash2 } from 'lucide-react';
import type { CategorizationRule } from '@shared/types';
import { api, ApiError } from '../lib/api';
import { useLedger } from '../lib/ledgerContext';
import { useToast } from '../lib/toast';
import { Modal } from './ui/Modal';

interface RulesManagerModalProps {
  open: boolean;
  onClose: () => void;
}

export function RulesManagerModal({ open, onClose }: RulesManagerModalProps) {
  const { categories } = useLedger();
  const toast = useToast();

  const [rules, setRules] = useState<CategorizationRule[]>([]);
  const [loading, setLoading] = useState(false);

  const [name, setName] = useState('');
  const [matchField, setMatchField] = useState<'merchant' | 'note' | 'any'>('merchant');
  const [matchType, setMatchType] = useState<'contains' | 'starts_with' | 'exact'>('contains');
  const [pattern, setPattern] = useState('');
  const [txType, setTxType] = useState<'expense' | 'income' | 'any'>('expense');
  const [categoryId, setCategoryId] = useState('');
  const [tag, setTag] = useState('');
  const [saving, setSaving] = useState(false);

  const loadRules = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.getRules();
      setRules(res.items);
    } catch {
      toast.error('Could not load auto-categorization rules');
    } finally {
      setLoading(false);
    }
  }, [toast]);

  useEffect(() => {
    if (open) void loadRules();
  }, [open, loadRules]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pattern.trim()) {
      toast.error('Enter a match pattern (e.g. DARAZ or WorldLink)');
      return;
    }
    if (!categoryId && !tag.trim()) {
      toast.error('Select a category or enter a tag to apply');
      return;
    }
    setSaving(true);
    try {
      await api.createRule({
        name: name.trim() || `Match "${pattern.trim()}"`,
        match_field: matchField,
        match_type: matchType,
        pattern: pattern.trim(),
        tx_type: txType,
        category_id: categoryId || null,
        tag: tag.trim(),
        priority: 100,
        is_active: true,
      });
      setName('');
      setPattern('');
      setTag('');
      setCategoryId('');
      await loadRules();
      toast.success('Rule added — runs automatically on manual entry and CSV imports');
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'Could not create rule');
    } finally {
      setSaving(false);
    }
  };

  const handleToggle = async (r: CategorizationRule) => {
    try {
      await api.updateRule(r.id, { is_active: !r.is_active });
      await loadRules();
    } catch {
      toast.error('Could not update rule');
    }
  };

  const handleDelete = async (id: string) => {
    try {
      await api.deleteRule(id);
      setRules((prev) => prev.filter((r) => r.id !== id));
      toast.success('Rule removed');
    } catch {
      toast.error('Could not remove rule');
    }
  };

  const eligibleCats =
    txType === 'any' ? categories : categories.filter((c) => c.type === txType);

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Auto-categorization rules"
      subtitle="Match merchant or note text automatically during manual entry and CSV Import Step 3"
      maxWidthClass="max-w-2xl"
    >
      <div className="space-y-5">
        <form
          onSubmit={handleCreate}
          className="rounded-xl border border-[var(--border)] bg-[var(--surface-subtle)] p-4 space-y-3"
        >
          <div className="flex items-center gap-2 text-xs font-semibold text-[var(--text-primary)]">
            <Sparkles className="h-3.5 w-3.5 text-[var(--text-secondary)]" strokeWidth={1.6} />
            <span>Create rule</span>
          </div>

          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
            <select
              value={matchField}
              onChange={(e) => setMatchField(e.target.value as 'merchant' | 'note' | 'any')}
              className="h-8 rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-2 text-xs"
            >
              <option value="merchant">If merchant</option>
              <option value="note">If note</option>
              <option value="any">If merchant or note</option>
            </select>
            <select
              value={matchType}
              onChange={(e) =>
                setMatchType(e.target.value as 'contains' | 'starts_with' | 'exact')
              }
              className="h-8 rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-2 text-xs"
            >
              <option value="contains">contains</option>
              <option value="starts_with">starts with</option>
              <option value="exact">equals exactly</option>
            </select>
            <input
              type="text"
              placeholder='e.g. "DARAZ" or "PATHAO"'
              value={pattern}
              onChange={(e) => setPattern(e.target.value)}
              className="h-8 rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-2.5 text-xs"
            />
          </div>

          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-4">
            <select
              value={txType}
              onChange={(e) => {
                setTxType(e.target.value as 'expense' | 'income' | 'any');
                setCategoryId('');
              }}
              className="h-8 rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-2 text-xs"
            >
              <option value="expense">On expenses</option>
              <option value="income">On income</option>
              <option value="any">Any type</option>
            </select>
            <select
              value={categoryId}
              onChange={(e) => setCategoryId(e.target.value)}
              className="h-8 rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-2 text-xs"
            >
              <option value="">Set category (optional)</option>
              {eligibleCats.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
            <input
              type="text"
              placeholder="Add tag (e.g. Online)"
              value={tag}
              onChange={(e) => setTag(e.target.value)}
              className="h-8 rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-2.5 text-xs"
            />
            <button
              type="submit"
              disabled={saving}
              className="inline-flex h-8 items-center justify-center gap-1 rounded-lg bg-[var(--btn-primary-bg)] px-3 text-xs font-medium text-[var(--btn-primary-text)] hover:bg-[var(--btn-primary-hover)] disabled:opacity-50"
            >
              <Plus className="h-3.5 w-3.5" strokeWidth={1.75} />
              <span>Add rule</span>
            </button>
          </div>
        </form>

        {/* Rules list */}
        {loading ? (
          <p className="py-6 text-center text-xs text-[var(--text-muted)]">Loading rules...</p>
        ) : rules.length === 0 ? (
          <p className="py-6 text-center text-xs text-[var(--text-muted)]">
            No auto-categorization rules defined yet.
          </p>
        ) : (
          <div className="max-h-72 overflow-y-auto divide-y divide-[var(--border)] rounded-xl border border-[var(--border)]">
            {rules.map((r) => (
              <div
                key={r.id}
                className={`flex items-center justify-between gap-3 bg-[var(--surface)] px-4 py-3 text-xs ${
                  !r.is_active ? 'opacity-55' : ''
                }`}
              >
                <div className="min-w-0 space-y-0.5">
                  <p className="font-medium text-[var(--text-primary)]">
                    If <span className="font-mono-num">{r.match_field}</span>{' '}
                    {r.match_type.replace('_', ' ')}{' '}
                    <code className="rounded bg-[var(--surface-subtle)] border border-[var(--border)] px-1.5 py-0.5">
                      {r.pattern}
                    </code>
                  </p>
                  <p className="text-[var(--text-secondary)]">
                    Then{' '}
                    {r.category_name ? `Category = ${r.category_name}` : 'Keep category'}
                    {r.tag ? ` · Tag = #${r.tag}` : ''}
                    {r.tx_type !== 'any' ? ` (${r.tx_type} only)` : ''}
                  </p>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <label className="inline-flex items-center gap-1.5 cursor-pointer text-[var(--text-muted)]">
                    <input
                      type="checkbox"
                      checked={r.is_active}
                      onChange={() => void handleToggle(r)}
                      className="h-3.5 w-3.5 accent-[var(--accent)]"
                    />
                    <span>On</span>
                  </label>
                  <button
                    type="button"
                    onClick={() => void handleDelete(r.id)}
                    className="rounded-md p-1.5 text-[var(--text-muted)] hover:bg-[var(--danger-bg)] hover:text-[var(--danger)]"
                    aria-label={`Delete rule ${r.name}`}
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
