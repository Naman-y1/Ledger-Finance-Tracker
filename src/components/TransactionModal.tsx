import React, { useEffect, useState } from 'react';
import type { TransactionType } from '@shared/types';
import { getTodayDate, isValidDateString } from '@shared/dates';
import { minorToInputString, parsePositiveMoneyToMinor } from '@shared/money';
import { Modal } from './ui/Modal';
import { useLedger } from '../lib/ledgerContext';
import { api, ApiError } from '../lib/api';
import { useToast } from '../lib/toast';

export function TransactionModal() {
  const {
    currency: workspaceCurrency,
    txModalOpen,
    txModalInitial,
    closeTxModal,
    activeAccounts,
    accounts,
    categories,
    bumpRevision,
  } = useLedger();
  const toast = useToast();

  const editing = txModalInitial?.editTransaction ?? null;

  const [type, setType] = useState<TransactionType>('expense');
  const [accountId, setAccountId] = useState('');
  const [toAccountId, setToAccountId] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [amountInput, setAmountInput] = useState('');
  const [date, setDate] = useState(getTodayDate());
  const [merchant, setMerchant] = useState('');
  const [note, setNote] = useState('');
  const [isRefund, setIsRefund] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});

  useEffect(() => {
    if (!txModalOpen) return;
    setErrors({});

    if (editing) {
      setType(editing.type);
      if (editing.type === 'transfer') {
        const fromId =
          editing.transfer_direction === 'out'
            ? editing.account_id
            : editing.counterpart_account_id ?? editing.account_id;
        const destId =
          editing.transfer_direction === 'in'
            ? editing.account_id
            : editing.counterpart_account_id ?? '';
        setAccountId(fromId);
        setToAccountId(destId);
      } else {
        setAccountId(editing.account_id);
        setToAccountId('');
      }
      setCategoryId(editing.category_id ?? '');
      setAmountInput(minorToInputString(editing.amount_minor));
      setDate(editing.date);
      setMerchant(editing.merchant);
      setNote(editing.note);
      setIsRefund(editing.is_refund);
      return;
    }

    const initialType = txModalInitial?.type ?? 'expense';
    setType(initialType);
    const defaultFrom = txModalInitial?.accountId ?? activeAccounts[0]?.id ?? '';
    const defaultTo = activeAccounts.find((a) => a.id !== defaultFrom)?.id ?? '';
    setAccountId(defaultFrom);
    setToAccountId(defaultTo);
    setCategoryId(txModalInitial?.categoryId ?? '');
    setAmountInput('');
    setDate(getTodayDate());
    setMerchant('');
    setNote('');
    setIsRefund(false);
  }, [txModalOpen, editing, txModalInitial, activeAccounts]);

  const selectableAccounts = editing ? accounts : activeAccounts;
  const selectedAccount = selectableAccounts.find((a) => a.id === accountId);
  const activeCurrency = selectedAccount?.currency ?? workspaceCurrency;
  const filteredCategories = categories.filter((c) => c.type === type);

  const handleTypeSwitch = (nextType: TransactionType) => {
    if (editing && editing.type === 'transfer') return;
    setType(nextType);
    setErrors({});
    if (nextType !== 'expense') {
      setIsRefund(false);
    }
    if (nextType === 'transfer') {
      setCategoryId('');
      if (!toAccountId || toAccountId === accountId) {
        const alt = selectableAccounts.find((a) => a.id !== accountId)?.id ?? '';
        setToAccountId(alt);
      }
    } else {
      const cat = categories.find((c) => c.id === categoryId);
      if (cat && cat.type !== nextType) {
        setCategoryId('');
      }
    }
  };

  const validate = (): { minor: number } | null => {
    const nextErrors: Record<string, string> = {};
    const minor = parsePositiveMoneyToMinor(amountInput);
    if (!minor) {
      nextErrors.amount = 'Enter a valid amount greater than 0';
    }
    if (!isValidDateString(date)) {
      nextErrors.date = 'Enter a valid calendar date';
    }
    if (!accountId) {
      nextErrors.account = 'Select an account';
    }
    if (type === 'transfer') {
      if (!toAccountId) {
        nextErrors.toAccount = 'Select a destination account';
      } else if (toAccountId === accountId) {
        nextErrors.toAccount = 'From and To accounts must be different';
      }
    }

    setErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0 || !minor) return null;
    return { minor };
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const valid = validate();
    if (!valid) return;

    setSubmitting(true);
    try {
      if (editing) {
        await api.updateTransaction(editing.id, {
          type,
          account_id: accountId,
          to_account_id: type === 'transfer' ? toAccountId : null,
          category_id: type === 'transfer' ? null : categoryId || null,
          amount_minor: valid.minor,
          date,
          merchant: merchant.trim(),
          note: note.trim(),
          is_refund: type === 'expense' ? isRefund : false,
        });
        toast.success(
          type === 'transfer' ? 'Transfer pair updated' : 'Transaction updated'
        );
      } else {
        await api.createTransaction({
          type,
          account_id: accountId,
          to_account_id: type === 'transfer' ? toAccountId : null,
          category_id: type === 'transfer' ? null : categoryId || null,
          amount_minor: valid.minor,
          date,
          merchant: merchant.trim(),
          note: note.trim(),
          is_refund: type === 'expense' ? isRefund : false,
        });
        toast.success(
          type === 'transfer'
            ? 'Transfer recorded across both accounts'
            : type === 'income'
              ? 'Income recorded'
              : isRefund
                ? 'Expense refund recorded'
                : 'Expense recorded'
        );
      }
      bumpRevision();
      closeTxModal();
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : 'Could not save transaction';
      toast.error(msg);
      setErrors((prev) => ({ ...prev, form: msg }));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      open={txModalOpen}
      onClose={closeTxModal}
      title={editing ? 'Edit transaction' : 'Add transaction'}
      subtitle={
        editing && editing.type === 'transfer'
          ? 'Changes sync automatically across both linked transfer legs'
          : undefined
      }
    >
      <form onSubmit={handleSubmit} className="space-y-4">
        {/* Type tabs */}
        <div
          className="grid grid-cols-3 gap-1 rounded-lg border border-[var(--border)] bg-[var(--surface-subtle)] p-1"
          role="tablist"
        >
          {(['expense', 'income', 'transfer'] as const).map((tab) => {
            const disabled = Boolean(
              editing &&
                ((editing.type === 'transfer' && tab !== 'transfer') ||
                  (editing.type !== 'transfer' && tab === 'transfer'))
            );
            const active = type === tab;
            return (
              <button
                key={tab}
                type="button"
                role="tab"
                aria-selected={active}
                disabled={disabled}
                onClick={() => handleTypeSwitch(tab)}
                className={`h-8 rounded-md text-sm font-medium capitalize transition-colors ${
                  active
                    ? 'bg-[var(--surface)] text-[var(--text-primary)] shadow-[var(--shadow-sm)] border border-[var(--border)]'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                } ${disabled ? 'opacity-40 cursor-not-allowed' : ''}`}
              >
                {tab}
              </button>
            );
          })}
        </div>

        {/* Amount & Date */}
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1.5">
              Amount ({activeCurrency})
            </label>
            <input
              type="text"
              inputMode="decimal"
              autoFocus
              placeholder="0.00"
              value={amountInput}
              onChange={(e) => {
                setAmountInput(e.target.value);
                if (errors.amount) setErrors((p) => ({ ...p, amount: '' }));
              }}
              className="font-mono-num w-full rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-3 py-2 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
            />
            {errors.amount && (
              <p className="mt-1 text-xs text-[var(--danger)]">{errors.amount}</p>
            )}
          </div>

          <div>
            <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1.5">
              Date
            </label>
            <input
              type="date"
              value={date}
              onChange={(e) => {
                setDate(e.target.value);
                if (errors.date) setErrors((p) => ({ ...p, date: '' }));
              }}
              className="font-mono-num w-full rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-3 py-2 text-sm text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
            />
            {errors.date && (
              <p className="mt-1 text-xs text-[var(--danger)]">{errors.date}</p>
            )}
          </div>
        </div>

        {/* Accounts */}
        {type === 'transfer' ? (
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1.5">
                From account
              </label>
              <select
                value={accountId}
                onChange={(e) => {
                  setAccountId(e.target.value);
                  if (errors.account || errors.toAccount) {
                    setErrors((p) => ({ ...p, account: '', toAccount: '' }));
                  }
                }}
                className="w-full rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-3 py-2 text-sm text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
              >
                <option value="">Select account</option>
                {selectableAccounts.map((acc) => (
                  <option key={acc.id} value={acc.id}>
                    {acc.name} ({acc.currency})
                  </option>
                ))}
              </select>
              {errors.account && (
                <p className="mt-1 text-xs text-[var(--danger)]">{errors.account}</p>
              )}
            </div>

            <div>
              <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1.5">
                To account
              </label>
              <select
                value={toAccountId}
                onChange={(e) => {
                  setToAccountId(e.target.value);
                  if (errors.toAccount) setErrors((p) => ({ ...p, toAccount: '' }));
                }}
                className="w-full rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-3 py-2 text-sm text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
              >
                <option value="">Select account</option>
                {selectableAccounts.map((acc) => (
                  <option key={acc.id} value={acc.id}>
                    {acc.name} ({acc.currency})
                  </option>
                ))}
              </select>
              {errors.toAccount && (
                <p className="mt-1 text-xs text-[var(--danger)]">{errors.toAccount}</p>
              )}
            </div>
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1.5">
                Account
              </label>
              <select
                value={accountId}
                onChange={(e) => {
                  setAccountId(e.target.value);
                  if (errors.account) setErrors((p) => ({ ...p, account: '' }));
                }}
                className="w-full rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-3 py-2 text-sm text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
              >
                <option value="">Select account</option>
                {selectableAccounts.map((acc) => (
                  <option key={acc.id} value={acc.id}>
                    {acc.name} ({acc.currency})
                  </option>
                ))}
              </select>
              {errors.account && (
                <p className="mt-1 text-xs text-[var(--danger)]">{errors.account}</p>
              )}
            </div>

            <div>
              <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1.5">
                Category
              </label>
              <select
                value={categoryId}
                onChange={(e) => setCategoryId(e.target.value)}
                className="w-full rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-3 py-2 text-sm text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
              >
                <option value="">Uncategorized</option>
                {filteredCategories.map((cat) => (
                  <option key={cat.id} value={cat.id}>
                    {cat.name}
                  </option>
                ))}
              </select>
            </div>
          </div>
        )}

        {/* Merchant */}
        <div>
          <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1.5">
            {type === 'transfer' ? 'Transfer description' : 'Merchant or payee'}
          </label>
          <input
            type="text"
            placeholder={
              type === 'transfer'
                ? 'Monthly savings transfer'
                : type === 'income'
                  ? 'Northstar Payroll'
                  : 'Trader Joe\'s'
            }
            value={merchant}
            onChange={(e) => setMerchant(e.target.value)}
            className="w-full rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-3 py-2 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
          />
        </div>

        {/* Refund toggle on Expense */}
        {type === 'expense' && (
          <label className="flex items-start gap-2.5 rounded-lg border border-[var(--border)] bg-[var(--surface-subtle)] px-3 py-2.5 cursor-pointer">
            <input
              type="checkbox"
              checked={isRefund}
              onChange={(e) => setIsRefund(e.target.checked)}
              className="mt-0.5 h-4 w-4 rounded border-[var(--border-strong)] accent-[var(--accent)]"
            />
            <span className="text-xs leading-relaxed text-[var(--text-secondary)]">
              <strong className="font-medium text-[var(--text-primary)]">
                Mark as refund or reversal
              </strong>{' '}
              — credits the account and reduces category spending without inflating income
            </span>
          </label>
        )}

        {/* Note */}
        <div>
          <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1.5">
            Note (optional)
          </label>
          <textarea
            rows={2}
            placeholder="Add context or receipt reference"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            className="w-full rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-3 py-2 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] resize-none"
          />
        </div>

        {errors.form && (
          <p className="rounded-lg bg-[var(--danger-bg)] px-3 py-2 text-xs text-[var(--danger)]">
            {errors.form}
          </p>
        )}

        <div className="flex items-center justify-end gap-2 pt-2 border-t border-[var(--border)]">
          <button
            type="button"
            onClick={closeTxModal}
            className="h-9 rounded-lg border border-[var(--border-strong)] px-4 text-sm font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={submitting || selectableAccounts.length === 0}
            className="h-9 rounded-lg bg-[var(--btn-primary-bg)] px-4 text-sm font-medium text-[var(--btn-primary-text)] transition-colors hover:bg-[var(--btn-primary-hover)] disabled:opacity-50"
          >
            {submitting
              ? 'Saving...'
              : editing
                ? 'Save changes'
                : type === 'transfer'
                  ? 'Record transfer'
                  : 'Save transaction'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
