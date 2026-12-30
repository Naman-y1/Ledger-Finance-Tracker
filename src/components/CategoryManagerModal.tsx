import React, { useState } from 'react';
import { Plus, Trash2, AlertTriangle } from 'lucide-react';
import type { CategoryType, CategoryWithUsage } from '@shared/types';
import { Modal } from './ui/Modal';
import {
  CATEGORY_COLOR_SWATCHES,
  CATEGORY_ICON_OPTIONS,
  CategoryIcon,
} from './CategoryIcon';
import { useLedger } from '../lib/ledgerContext';
import { api, ApiError } from '../lib/api';
import { useToast } from '../lib/toast';

interface CategoryManagerModalProps {
  open: boolean;
  onClose: () => void;
}

export function CategoryManagerModal({ open, onClose }: CategoryManagerModalProps) {
  const { categories, bumpRevision } = useLedger();
  const toast = useToast();

  const [name, setName] = useState('');
  const [type, setType] = useState<CategoryType>('expense');
  const [color, setColor] = useState(CATEGORY_COLOR_SWATCHES[3]);
  const [icon, setIcon] = useState('tag');
  const [saving, setSaving] = useState(false);

  const [deletingCat, setDeletingCat] = useState<CategoryWithUsage | null>(null);
  const [deleteMode, setDeleteMode] = useState<'reassign' | 'uncategorize'>('reassign');
  const [reassignTargetId, setReassignTargetId] = useState('');
  const [deleting, setDeleting] = useState(false);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      toast.error('Category name is required');
      return;
    }
    setSaving(true);
    try {
      await api.createCategory({ name: name.trim(), type, color, icon });
      toast.success(`Category "${name.trim()}" created`);
      setName('');
      bumpRevision();
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'Failed to create category');
    } finally {
      setSaving(false);
    }
  };

  const openDeletePrompt = (cat: CategoryWithUsage) => {
    const siblings = categories.filter((c) => c.type === cat.type && c.id !== cat.id);
    setDeletingCat(cat);
    if (cat.transaction_count > 0 && siblings.length > 0) {
      setDeleteMode('reassign');
      setReassignTargetId(siblings[0].id);
    } else {
      setDeleteMode('uncategorize');
      setReassignTargetId('');
    }
  };

  const handleConfirmDelete = async () => {
    if (!deletingCat) return;
    setDeleting(true);
    try {
      const res = await api.deleteCategory(deletingCat.id, {
        mode: deleteMode,
        targetCategoryId: deleteMode === 'reassign' ? reassignTargetId : undefined,
      });
      toast.success(
        res.affected_transactions > 0
          ? deleteMode === 'reassign'
            ? `Category deleted and ${res.affected_transactions} transactions reassigned`
            : `Category deleted and ${res.affected_transactions} transactions left uncategorized`
          : `Category "${deletingCat.name}" deleted`
      );
      setDeletingCat(null);
      bumpRevision();
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'Failed to delete category');
    } finally {
      setDeleting(false);
    }
  };

  const siblingsForDelete = deletingCat
    ? categories.filter((c) => c.type === deletingCat.type && c.id !== deletingCat.id)
    : [];

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Manage categories"
      subtitle="Add income or expense categories, or safely remove unused ones"
      maxWidthClass="max-w-xl"
    >
      <div className="space-y-6">
        {/* Safe delete confirmation banner */}
        {deletingCat && (
          <div className="rounded-xl border border-[var(--danger)]/35 bg-[var(--danger-bg)] p-4 space-y-3">
            <div className="flex items-start gap-2.5">
              <AlertTriangle className="h-4 w-4 mt-0.5 shrink-0 text-[var(--danger)]" strokeWidth={1.75} />
              <div className="text-sm">
                <p className="font-medium text-[var(--text-primary)]">
                  Delete "{deletingCat.name}"?
                </p>
                <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
                  {deletingCat.transaction_count > 0
                    ? `This category is used by ${deletingCat.transaction_count} existing ${
                        deletingCat.transaction_count === 1 ? 'transaction' : 'transactions'
                      }. Choose how to handle them safely:`
                    : 'No transactions currently use this category.'}
                </p>
              </div>
            </div>

            {deletingCat.transaction_count > 0 && (
              <div className="space-y-2 pl-6">
                {siblingsForDelete.length > 0 && (
                  <label className="flex items-center gap-2 text-xs text-[var(--text-primary)]">
                    <input
                      type="radio"
                      name="deleteMode"
                      checked={deleteMode === 'reassign'}
                      onChange={() => setDeleteMode('reassign')}
                    />
                    <span>Reassign transactions to</span>
                    <select
                      value={reassignTargetId}
                      onChange={(e) => setReassignTargetId(e.target.value)}
                      disabled={deleteMode !== 'reassign'}
                      className="rounded-md border border-[var(--border-strong)] bg-[var(--surface)] px-2 py-1 text-xs"
                    >
                      {siblingsForDelete.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.name}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
                <label className="flex items-center gap-2 text-xs text-[var(--text-primary)]">
                  <input
                    type="radio"
                    name="deleteMode"
                    checked={deleteMode === 'uncategorize'}
                    onChange={() => setDeleteMode('uncategorize')}
                  />
                  <span>Leave transactions uncategorized</span>
                </label>
              </div>
            )}

            <div className="flex justify-end gap-2 pl-6">
              <button
                type="button"
                onClick={() => setDeletingCat(null)}
                className="h-8 rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-3 text-xs font-medium text-[var(--text-secondary)]"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={deleting}
                onClick={handleConfirmDelete}
                className="h-8 rounded-lg bg-[var(--danger)] px-3 text-xs font-medium text-white disabled:opacity-50"
              >
                {deleting ? 'Deleting...' : 'Confirm delete'}
              </button>
            </div>
          </div>
        )}

        {/* Create new category */}
        <form
          onSubmit={handleCreate}
          className="rounded-xl border border-[var(--border)] bg-[var(--surface-subtle)] p-4 space-y-3"
        >
          <p className="text-xs font-medium text-[var(--text-secondary)]">New category</p>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <input
              type="text"
              placeholder="Category name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="sm:col-span-2 rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-3 py-2 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
            />
            <select
              value={type}
              onChange={(e) => setType(e.target.value as CategoryType)}
              className="rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-3 py-2 text-sm text-[var(--text-primary)]"
            >
              <option value="expense">Expense</option>
              <option value="income">Income</option>
            </select>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-1.5">
              {CATEGORY_COLOR_SWATCHES.map((hex) => (
                <button
                  key={hex}
                  type="button"
                  onClick={() => setColor(hex)}
                  style={{ backgroundColor: hex }}
                  className={`h-5 w-5 rounded-full transition-transform ${
                    color === hex ? 'ring-2 ring-offset-2 ring-[var(--text-primary)] ring-offset-[var(--surface-subtle)]' : ''
                  }`}
                  aria-label={`Select color ${hex}`}
                />
              ))}
            </div>

            <div className="flex items-center gap-2">
              <select
                value={icon}
                onChange={(e) => setIcon(e.target.value)}
                className="rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-2.5 py-1.5 text-xs text-[var(--text-primary)]"
                aria-label="Category icon"
              >
                {CATEGORY_ICON_OPTIONS.map((ic) => (
                  <option key={ic} value={ic}>
                    {ic}
                  </option>
                ))}
              </select>

              <button
                type="submit"
                disabled={saving}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-[var(--btn-primary-bg)] px-3 text-xs font-medium text-[var(--btn-primary-text)] hover:bg-[var(--btn-primary-hover)] disabled:opacity-50"
              >
                <Plus className="h-3.5 w-3.5" strokeWidth={1.75} />
                <span>Add</span>
              </button>
            </div>
          </div>
        </form>

        {/* Category list grouped by Expense / Income */}
        {(['expense', 'income'] as const).map((groupType) => {
          const group = categories.filter((c) => c.type === groupType);
          return (
            <div key={groupType}>
              <h3 className="mb-2 text-xs font-medium text-[var(--text-secondary)] capitalize">
                {groupType} categories ({group.length})
              </h3>
              <div className="divide-y divide-[var(--border)] rounded-xl border border-[var(--border)] bg-[var(--surface)]">
                {group.map((cat) => (
                  <div
                    key={cat.id}
                    className="flex items-center justify-between px-3.5 py-2.5 text-sm"
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <span
                        className="h-2.5 w-2.5 rounded-full shrink-0"
                        style={{ backgroundColor: cat.color }}
                      />
                      <span className="text-[var(--text-secondary)]">
                        <CategoryIcon name={cat.icon} className="h-4 w-4" />
                      </span>
                      <span className="truncate font-medium text-[var(--text-primary)]">
                        {cat.name}
                      </span>
                    </div>

                    <div className="flex items-center gap-3 shrink-0">
                      <span className="font-mono-num text-xs text-[var(--text-muted)]">
                        {cat.transaction_count} tx
                      </span>
                      <button
                        type="button"
                        onClick={() => openDeletePrompt(cat)}
                        className="rounded-md p-1.5 text-[var(--text-muted)] transition-colors hover:bg-[var(--danger-bg)] hover:text-[var(--danger)]"
                        aria-label={`Delete ${cat.name}`}
                      >
                        <Trash2 className="h-3.5 w-3.5" strokeWidth={1.6} />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          );
        })}
      </div>
    </Modal>
  );
}
