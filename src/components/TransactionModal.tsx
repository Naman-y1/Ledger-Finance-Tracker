import React, { useEffect, useState } from 'react';
import {
  ChevronDown,
  ChevronUp,
  MessageSquareText,
  Plus,
  Sparkles,
  Split,
  Trash2,
  Users,
} from 'lucide-react';
import type {
  ReconciliationStatus,
  ReimbursementStatus,
  TransactionType,
} from '@shared/types';
import { getTodayDate, isValidDateString } from '@shared/dates';
import { formatBsDate } from '@shared/bsCalendar';
import { minorToInputString, parsePositiveMoneyToMinor } from '@shared/money';
import { parseWalletSmsText } from '@shared/walletParser';
import { Modal } from './ui/Modal';
import { useLedger } from '../lib/ledgerContext';
import { api, ApiError } from '../lib/api';
import { useToast } from '../lib/toast';

interface SplitDraft {
  key: string;
  category_id: string;
  amount: string;
  note: string;
}

export function TransactionModal() {
  const {
    currency: workspaceCurrency,
    calendarSystem,
    formatMoney,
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

  // Power features
  const [reconciliationStatus, setReconciliationStatus] =
    useState<ReconciliationStatus>('uncleared');
  const [tagsInput, setTagsInput] = useState('');

  // Multi-category splits
  const [splitEnabled, setSplitEnabled] = useState(false);
  const [splits, setSplits] = useState<SplitDraft[]>([]);

  // Shared Expense / "Who Owes Me"
  const [reimbStatus, setReimbStatus] = useState<ReimbursementStatus>('none');
  const [reimbParty, setReimbParty] = useState('');
  const [reimbAmountInput, setReimbAmountInput] = useState('');

  // Quick-log SMS / Digital Wallet parser
  const [smsOpen, setSmsOpen] = useState(false);
  const [smsText, setSmsText] = useState('');

  // Auto-categorization rule live match
  const [ruleMatch, setRuleMatch] = useState<{
    ruleName: string;
    categoryId: string | null;
    tag: string;
  } | null>(null);

  const [submitting, setSubmitting] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});

  useEffect(() => {
    if (!txModalOpen) return;
    setErrors({});
    setSmsOpen(false);
    setSmsText('');
    setRuleMatch(null);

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
      setReconciliationStatus(editing.reconciliation_status ?? 'uncleared');
      setTagsInput((editing.tags ?? []).join(', '));
      setReimbStatus(editing.reimbursement_status ?? 'none');
      setReimbParty(editing.reimbursement_counterparty ?? '');
      setReimbAmountInput(
        editing.reimbursable_minor > 0 ? minorToInputString(editing.reimbursable_minor) : ''
      );
      if (editing.splits && editing.splits.length > 0) {
        setSplitEnabled(true);
        setSplits(
          editing.splits.map((s, idx) => ({
            key: s.id || `sp-${idx}`,
            category_id: s.category_id ?? '',
            amount: minorToInputString(s.amount_minor),
            note: s.note ?? '',
          }))
        );
      } else {
        setSplitEnabled(false);
        setSplits([]);
      }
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
    setReconciliationStatus('uncleared');
    setTagsInput('');
    setSplitEnabled(false);
    setSplits([]);
    setReimbStatus('none');
    setReimbParty('');
    setReimbAmountInput('');
  }, [txModalOpen, editing, txModalInitial, activeAccounts]);

  // Evaluate user's auto-categorization rules live when typing merchant or note
  useEffect(() => {
    if (!txModalOpen || type === 'transfer' || (!merchant.trim() && !note.trim())) {
      setRuleMatch(null);
      return;
    }
    let active = true;
    const timer = window.setTimeout(() => {
      api
        .evaluateRules({ merchant: merchant.trim(), note: note.trim(), type })
        .then((res) => {
          if (!active) return;
          if (res.match) {
            setRuleMatch({
              ruleName: res.match.rule_name,
              categoryId: res.match.category_id,
              tag: res.match.tag,
            });
          } else {
            setRuleMatch(null);
          }
        })
        .catch(() => {
          if (active) setRuleMatch(null);
        });
    }, 260);

    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [txModalOpen, merchant, note, type]);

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
      setReimbStatus('none');
      setReimbParty('');
      setReimbAmountInput('');
    }
    if (nextType === 'transfer') {
      setCategoryId('');
      setSplitEnabled(false);
      setSplits([]);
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

  const handleParseWalletSms = () => {
    const parsed = parseWalletSmsText(smsText, date);
    if (!parsed) {
      toast.error('Could not detect an amount from the pasted SMS or receipt text');
      return;
    }
    setType(parsed.type);
    setAmountInput(minorToInputString(parsed.amount_minor));
    setDate(parsed.date);
    setMerchant(parsed.merchant);
    setNote(parsed.note);
    setSmsOpen(false);
    setSmsText('');
    toast.success(`Pre-filled from ${parsed.provider} alert`);
  };

  const handleApplyRuleMatch = () => {
    if (!ruleMatch) return;
    if (ruleMatch.categoryId && !splitEnabled) {
      setCategoryId(ruleMatch.categoryId);
    }
    if (ruleMatch.tag) {
      const existingTags = tagsInput
        .split(',')
        .map((t) => t.trim())
        .filter(Boolean);
      if (!existingTags.some((t) => t.toLowerCase() === ruleMatch.tag.toLowerCase())) {
        existingTags.push(ruleMatch.tag);
        setTagsInput(existingTags.join(', '));
      }
    }
    toast.info(`Applied rule "${ruleMatch.ruleName}"`);
  };

  const toggleSplitMode = () => {
    if (splitEnabled) {
      setSplitEnabled(false);
      setSplits([]);
      return;
    }
    const totalMinor = parsePositiveMoneyToMinor(amountInput) ?? 0;
    const half = Math.floor(totalMinor / 2);
    const otherHalf = totalMinor - half;
    setSplitEnabled(true);
    setSplits([
      {
        key: `sp-${Date.now()}-1`,
        category_id: categoryId || filteredCategories[0]?.id || '',
        amount: half > 0 ? minorToInputString(half) : '',
        note: '',
      },
      {
        key: `sp-${Date.now()}-2`,
        category_id: filteredCategories[1]?.id || '',
        amount: otherHalf > 0 ? minorToInputString(otherHalf) : '',
        note: '',
      },
    ]);
  };

  const addSplitRow = () => {
    const totalMinor = parsePositiveMoneyToMinor(amountInput) ?? 0;
    const currentSum = splits.reduce((acc, s) => acc + (parsePositiveMoneyToMinor(s.amount) ?? 0), 0);
    const remaining = Math.max(0, totalMinor - currentSum);
    setSplits((prev) => [
      ...prev,
      {
        key: `sp-${Date.now()}-${prev.length}`,
        category_id: '',
        amount: remaining > 0 ? minorToInputString(remaining) : '',
        note: '',
      },
    ]);
  };

  const parsedTotalMinor = parsePositiveMoneyToMinor(amountInput) ?? 0;
  const splitAllocatedMinor = splits.reduce(
    (acc, s) => acc + (parsePositiveMoneyToMinor(s.amount) ?? 0),
    0
  );
  const splitRemainingMinor = parsedTotalMinor - splitAllocatedMinor;

  const validate = (): {
    minor: number;
    parsedSplits: Array<{ category_id: string | null; amount_minor: number; note: string }>;
    reimbMinor: number;
    tags: string[];
  } | null => {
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

    const parsedSplits: Array<{ category_id: string | null; amount_minor: number; note: string }> =
      [];
    if (type !== 'transfer' && splitEnabled) {
      if (splits.length < 2) {
        nextErrors.splits = 'Add at least 2 split lines or disable split mode';
      } else {
        let sum = 0;
        for (const s of splits) {
          const sm = parsePositiveMoneyToMinor(s.amount);
          if (!sm) {
            nextErrors.splits = 'Every split line needs a positive amount';
            break;
          }
          sum += sm;
          parsedSplits.push({
            category_id: s.category_id || null,
            amount_minor: sm,
            note: s.note.trim(),
          });
        }
        if (!nextErrors.splits && minor && sum !== minor) {
          nextErrors.splits = `Split lines must sum exactly to ${formatMoney(minor, activeCurrency)}`;
        }
      }
    }

    let reimbMinor = 0;
    if (type === 'expense' && reimbStatus !== 'none') {
      const rm = parsePositiveMoneyToMinor(reimbAmountInput);
      if (!rm) {
        nextErrors.reimb = 'Enter the reimbursable share greater than 0';
      } else if (minor && rm > minor) {
        nextErrors.reimb = 'Reimbursable share cannot exceed total amount';
      } else {
        reimbMinor = rm;
      }
    }

    const tags = Array.from(
      new Set(
        tagsInput
          .split(',')
          .map((t) => t.trim().replace(/^#/, ''))
          .filter(Boolean)
      )
    ).slice(0, 12);

    setErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0 || !minor) return null;
    return { minor, parsedSplits, reimbMinor, tags };
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const valid = validate();
    if (!valid) return;

    setSubmitting(true);
    try {
      const payload = {
        type,
        account_id: accountId,
        to_account_id: type === 'transfer' ? toAccountId : null,
        category_id: type === 'transfer' || splitEnabled ? null : categoryId || null,
        amount_minor: valid.minor,
        date,
        merchant: merchant.trim(),
        note: note.trim(),
        is_refund: type === 'expense' ? isRefund : false,
        reconciliation_status: reconciliationStatus,
        tags: valid.tags,
        reimbursement_status: type === 'expense' ? reimbStatus : ('none' as ReimbursementStatus),
        reimbursement_counterparty:
          type === 'expense' && reimbStatus !== 'none' ? reimbParty.trim() : '',
        reimbursable_minor: type === 'expense' && reimbStatus !== 'none' ? valid.reimbMinor : 0,
        splits: type !== 'transfer' ? valid.parsedSplits : [],
      };

      if (editing) {
        await api.updateTransaction(editing.id, payload);
        toast.success(
          type === 'transfer' ? 'Transfer pair updated' : 'Transaction updated'
        );
      } else {
        await api.createTransaction(payload);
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
      maxWidthClass="max-w-xl"
    >
      <form onSubmit={handleSubmit} className="space-y-4">
        {/* Quick-Log Wallet / Bank SMS Parser (new entries) */}
        {!editing && (
          <div className="rounded-xl border border-[var(--border)] bg-[var(--surface-subtle)] overflow-hidden">
            <button
              type="button"
              onClick={() => setSmsOpen((o) => !o)}
              className="flex w-full items-center justify-between px-3.5 py-2 text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            >
              <span className="inline-flex items-center gap-2">
                <MessageSquareText className="h-3.5 w-3.5" strokeWidth={1.6} />
                <span>Quick-log from eSewa, Khalti, connectIPS, or bank SMS</span>
              </span>
              {smsOpen ? (
                <ChevronUp className="h-3.5 w-3.5" strokeWidth={1.6} />
              ) : (
                <ChevronDown className="h-3.5 w-3.5" strokeWidth={1.6} />
              )}
            </button>
            {smsOpen && (
              <div className="border-t border-[var(--border)] p-3 space-y-2.5 bg-[var(--surface)]">
                <textarea
                  rows={2}
                  value={smsText}
                  onChange={(e) => setSmsText(e.target.value)}
                  placeholder='Paste alert text, e.g. "You have paid NPR 1,450.00 to WorldLink Communications via eSewa on 2026-12-28. Ref: ESW8831"'
                  className="w-full rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-2.5 py-2 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] resize-none"
                />
                <div className="flex justify-end">
                  <button
                    type="button"
                    disabled={!smsText.trim()}
                    onClick={handleParseWalletSms}
                    className="h-7 rounded-md bg-[var(--btn-primary-bg)] px-3 text-xs font-medium text-[var(--btn-primary-text)] hover:bg-[var(--btn-primary-hover)] disabled:opacity-45"
                  >
                    Parse and pre-fill
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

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
            <div className="flex items-center justify-between mb-1.5">
              <label className="text-xs font-medium text-[var(--text-secondary)]">Date</label>
              {calendarSystem === 'bs' && isValidDateString(date) && (
                <span className="font-mono-num text-[11px] text-[var(--text-muted)]">
                  BS: {formatBsDate(date, true)}
                </span>
              )}
            </div>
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

        {/* Accounts & Category */}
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
                className="w-full rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-3 py-2 text-sm text-[var(--text-primary)]"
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
                className="w-full rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-3 py-2 text-sm text-[var(--text-primary)]"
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
                className="w-full rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-3 py-2 text-sm text-[var(--text-primary)]"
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
              <div className="flex items-center justify-between mb-1.5">
                <label className="text-xs font-medium text-[var(--text-secondary)]">
                  Category
                </label>
                <button
                  type="button"
                  onClick={toggleSplitMode}
                  className="inline-flex items-center gap-1 text-[11px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                >
                  <Split className="h-3 w-3" strokeWidth={1.6} />
                  <span>{splitEnabled ? 'Single category' : 'Split categories'}</span>
                </button>
              </div>
              {splitEnabled ? (
                <div className="flex h-[38px] items-center rounded-lg border border-[var(--border)] bg-[var(--surface-subtle)] px-3 text-xs text-[var(--text-secondary)]">
                  Split across {splits.length} lines below
                </div>
              ) : (
                <select
                  value={categoryId}
                  onChange={(e) => setCategoryId(e.target.value)}
                  className="w-full rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-3 py-2 text-sm text-[var(--text-primary)]"
                >
                  <option value="">Uncategorized</option>
                  {filteredCategories.map((cat) => (
                    <option key={cat.id} value={cat.id}>
                      {cat.name}
                    </option>
                  ))}
                </select>
              )}
            </div>
          </div>
        )}

        {/* Multi-Category Splits Editor */}
        {type !== 'transfer' && splitEnabled && (
          <div className="rounded-xl border border-[var(--border)] bg-[var(--surface-subtle)] p-3.5 space-y-2.5">
            <div className="flex items-center justify-between text-xs">
              <span className="font-medium text-[var(--text-primary)]">Category splits</span>
              <span
                className={`font-mono-num font-medium ${
                  parsedTotalMinor > 0 && splitRemainingMinor === 0
                    ? 'text-[var(--positive)]'
                    : 'text-[var(--warning)]'
                }`}
              >
                {splitRemainingMinor === 0 && parsedTotalMinor > 0
                  ? 'Balanced (0.00 left)'
                  : `Unallocated: ${formatMoney(splitRemainingMinor, activeCurrency)}`}
              </span>
            </div>

            <div className="space-y-2">
              {splits.map((sp, idx) => (
                <div key={sp.key} className="grid grid-cols-12 gap-2 items-center">
                  <select
                    value={sp.category_id}
                    onChange={(e) =>
                      setSplits((prev) =>
                        prev.map((row, i) =>
                          i === idx ? { ...row, category_id: e.target.value } : row
                        )
                      )
                    }
                    className="col-span-5 h-8 rounded-md border border-[var(--border-strong)] bg-[var(--surface)] px-2 text-xs"
                  >
                    <option value="">Uncategorized</option>
                    {filteredCategories.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                  <input
                    type="text"
                    inputMode="decimal"
                    placeholder="0.00"
                    value={sp.amount}
                    onChange={(e) =>
                      setSplits((prev) =>
                        prev.map((row, i) =>
                          i === idx ? { ...row, amount: e.target.value } : row
                        )
                      )
                    }
                    className="col-span-3 font-mono-num h-8 rounded-md border border-[var(--border-strong)] bg-[var(--surface)] px-2 text-right text-xs"
                  />
                  <input
                    type="text"
                    placeholder="Line note"
                    value={sp.note}
                    onChange={(e) =>
                      setSplits((prev) =>
                        prev.map((row, i) =>
                          i === idx ? { ...row, note: e.target.value } : row
                        )
                      )
                    }
                    className="col-span-3 h-8 rounded-md border border-[var(--border-strong)] bg-[var(--surface)] px-2 text-xs"
                  />
                  <button
                    type="button"
                    disabled={splits.length <= 2}
                    onClick={() => setSplits((prev) => prev.filter((_, i) => i !== idx))}
                    className="col-span-1 flex h-8 items-center justify-center rounded-md text-[var(--text-muted)] hover:text-[var(--danger)] disabled:opacity-30"
                    aria-label="Remove split line"
                  >
                    <Trash2 className="h-3.5 w-3.5" strokeWidth={1.6} />
                  </button>
                </div>
              ))}
            </div>

            <div className="flex items-center justify-between pt-1">
              <button
                type="button"
                onClick={addSplitRow}
                className="inline-flex items-center gap-1 text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              >
                <Plus className="h-3.5 w-3.5" strokeWidth={1.6} />
                <span>Add split line</span>
              </button>
              {errors.splits && <span className="text-xs text-[var(--danger)]">{errors.splits}</span>}
            </div>
          </div>
        )}

        {/* Merchant + Live Auto-Categorization Rule Banner */}
        <div className="space-y-2">
          <label className="block text-xs font-medium text-[var(--text-secondary)]">
            {type === 'transfer' ? 'Transfer description' : 'Merchant or payee'}
          </label>
          <input
            type="text"
            placeholder={
              type === 'transfer'
                ? 'Monthly savings transfer'
                : type === 'income'
                  ? 'Monthly salary'
                  : 'Bhat-Bhateni, Daraz, WorldLink'
            }
            value={merchant}
            onChange={(e) => setMerchant(e.target.value)}
            className="w-full rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-3 py-2 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)]"
          />

          {ruleMatch && (
            <div className="flex items-center justify-between gap-2 rounded-lg border border-[var(--border)] bg-[var(--surface-subtle)] px-3 py-1.5 text-xs">
              <span className="inline-flex items-center gap-1.5 text-[var(--text-secondary)] truncate">
                <Sparkles className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" strokeWidth={1.6} />
                <span className="truncate">
                  Rule matched: <strong className="text-[var(--text-primary)]">{ruleMatch.ruleName}</strong>
                  {ruleMatch.tag ? ` (+#${ruleMatch.tag})` : ''}
                </span>
              </span>
              <button
                type="button"
                onClick={handleApplyRuleMatch}
                className="shrink-0 rounded-md border border-[var(--border-strong)] bg-[var(--surface)] px-2 py-0.5 text-[11px] font-medium text-[var(--text-primary)] hover:bg-[var(--surface-hover)]"
              >
                Apply
              </button>
            </div>
          )}
        </div>

        {/* Tags & Reconciliation Status */}
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1.5">
              Tags (comma separated)
            </label>
            <input
              type="text"
              placeholder="Online, Work, Travel"
              value={tagsInput}
              onChange={(e) => setTagsInput(e.target.value)}
              className="w-full rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-3 py-2 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)]"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1.5">
              Reconciliation status
            </label>
            <select
              value={reconciliationStatus}
              onChange={(e) =>
                setReconciliationStatus(e.target.value as ReconciliationStatus)
              }
              className="w-full rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-3 py-2 text-xs text-[var(--text-primary)]"
            >
              <option value="uncleared">Uncleared</option>
              <option value="cleared">Cleared</option>
              <option value="reconciled">Reconciled</option>
            </select>
          </div>
        </div>

        {/* Shared Expense / "Who Owes Me" & Refund on Expense */}
        {type === 'expense' && (
          <div className="space-y-2.5">
            <div className="rounded-xl border border-[var(--border)] bg-[var(--surface-subtle)] p-3 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--text-primary)]">
                  <Users className="h-3.5 w-3.5 text-[var(--text-secondary)]" strokeWidth={1.6} />
                  <span>Shared expense / Who owes me</span>
                </span>
                <select
                  value={reimbStatus}
                  onChange={(e) => {
                    const next = e.target.value as ReimbursementStatus;
                    setReimbStatus(next);
                    if (next !== 'none' && !reimbAmountInput && parsedTotalMinor > 0) {
                      setReimbAmountInput(minorToInputString(Math.floor(parsedTotalMinor / 2)));
                    }
                  }}
                  className="h-7 rounded-md border border-[var(--border-strong)] bg-[var(--surface)] px-2 text-xs text-[var(--text-primary)]"
                >
                  <option value="none">Personal only</option>
                  <option value="owed">Owed to me</option>
                  <option value="settled">Settled</option>
                </select>
              </div>

              {reimbStatus !== 'none' && (
                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                  <div>
                    <label className="block text-[11px] text-[var(--text-muted)] mb-1">
                      Who owes / shared with
                    </label>
                    <input
                      type="text"
                      placeholder="Friends, Aarav, Team dinner"
                      value={reimbParty}
                      onChange={(e) => setReimbParty(e.target.value)}
                      className="h-8 w-full rounded-md border border-[var(--border-strong)] bg-[var(--surface)] px-2.5 text-xs"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-[var(--text-muted)] mb-1">
                      Reimbursable share ({activeCurrency})
                    </label>
                    <input
                      type="text"
                      inputMode="decimal"
                      placeholder="0.00"
                      value={reimbAmountInput}
                      onChange={(e) => setReimbAmountInput(e.target.value)}
                      className="font-mono-num h-8 w-full rounded-md border border-[var(--border-strong)] bg-[var(--surface)] px-2.5 text-xs"
                    />
                  </div>
                  <p className="sm:col-span-2 text-[11px] text-[var(--text-muted)]">
                    The reimbursable share is excluded from personal spending totals and budgets while
                    your account balance reflects the full cash paid.
                  </p>
                  {errors.reimb && (
                    <p className="sm:col-span-2 text-xs text-[var(--danger)]">{errors.reimb}</p>
                  )}
                </div>
              )}
            </div>

            <label className="flex items-start gap-2.5 rounded-lg border border-[var(--border)] bg-[var(--surface-subtle)] px-3 py-2 cursor-pointer">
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
          </div>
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
            className="w-full rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-3 py-2 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] resize-none"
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
