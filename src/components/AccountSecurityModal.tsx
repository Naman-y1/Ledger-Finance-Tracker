import React, { useState } from 'react';
import {
  AlertTriangle,
  Database,
  Download,
  KeyRound,
  RefreshCw,
  Trash2,
} from 'lucide-react';
import { Modal } from './ui/Modal';
import { useAuth } from '../lib/authContext';
import { useLedger } from '../lib/ledgerContext';
import { api, ApiError } from '../lib/api';
import { useToast } from '../lib/toast';

interface AccountSecurityModalProps {
  open: boolean;
  onClose: () => void;
}

export function AccountSecurityModal({ open, onClose }: AccountSecurityModalProps) {
  const { user, setUser, showRecoveryCodes, clearClientSession } = useAuth();
  const { accounts, bumpRevision } = useLedger();
  const toast = useToast();

  // Change password state
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [changingPw, setChangingPw] = useState(false);

  // Regenerate recovery codes state
  const [regenPassword, setRegenPassword] = useState('');
  const [regenerating, setRegenerating] = useState(false);

  // Personal export & opt-in sample data
  const [exporting, setExporting] = useState(false);
  const [loadingSample, setLoadingSample] = useState(false);

  // Delete account state
  const [deletePassword, setDeletePassword] = useState('');
  const [deleteConfirmText, setDeleteConfirmText] = useState('');
  const [deleting, setDeleting] = useState(false);

  if (!user) return null;

  const handleChangePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (newPassword.length < 8) {
      toast.error('New password must be at least 8 characters');
      return;
    }
    if (newPassword !== confirmPassword) {
      toast.error('New passwords do not match');
      return;
    }

    setChangingPw(true);
    try {
      const res = await api.changePassword({ currentPassword, newPassword });
      setUser(res.user);
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      toast.success('Password updated and other sessions signed out');
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'Failed to change password');
    } finally {
      setChangingPw(false);
    }
  };

  const handleRegenerateCodes = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!regenPassword) {
      toast.error('Enter your password to regenerate recovery codes');
      return;
    }
    setRegenerating(true);
    try {
      const res = await api.regenerateRecoveryCodes({ password: regenPassword });
      setRegenPassword('');
      setUser({ ...user, remaining_recovery_codes: res.remaining_recovery_codes });
      onClose();
      showRecoveryCodes(res.recoveryCodes);
      toast.success('Generated 8 new one-time recovery codes');
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'Could not regenerate recovery codes');
    } finally {
      setRegenerating(false);
    }
  };

  const handleExportOwnData = async () => {
    setExporting(true);
    try {
      const data = await api.exportMyData();
      const blob = new Blob([JSON.stringify(data, null, 2)], {
        type: 'application/json;charset=utf-8',
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `ledger-${user.username}-export.json`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      toast.success('Exported your personal ledger data');
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'Export failed');
    } finally {
      setExporting(false);
    }
  };

  const handleLoadSampleData = async () => {
    setLoadingSample(true);
    try {
      const res = await api.loadSampleData();
      bumpRevision();
      toast.success(
        `Loaded ${res.accountsCreated} sample accounts and ${res.transactionsCreated} transactions`
      );
      onClose();
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'Could not load sample data');
    } finally {
      setLoadingSample(false);
    }
  };

  const handleDeleteAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    if (deleteConfirmText.trim().toLowerCase() !== user.username.toLowerCase()) {
      toast.error(`Type "${user.username}" to confirm permanent deletion`);
      return;
    }
    if (!deletePassword) {
      toast.error('Enter your password to confirm deletion');
      return;
    }

    setDeleting(true);
    try {
      await api.deleteAccount({ password: deletePassword });
      onClose();
      await clearClientSession();
      toast.success('Account and all personal data permanently deleted');
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'Could not delete account');
    } finally {
      setDeleting(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={`Account & security — @${user.username}`}
      subtitle="Manage your password, one-time recovery codes, and private data"
      maxWidthClass="max-w-xl"
    >
      <div className="space-y-6">
        {/* Status strip */}
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--border)] bg-[var(--surface-subtle)] px-4 py-3 text-xs">
          <div>
            <p className="font-medium text-[var(--text-primary)]">@{user.username}</p>
            <p className="text-[var(--text-muted)]">
              Created {new Date(user.created_at).toLocaleDateString()}
            </p>
          </div>
          <div className="text-right">
            <p
              className={`font-mono-num font-medium ${
                user.remaining_recovery_codes <= 2
                  ? 'text-[var(--warning)]'
                  : 'text-[var(--text-primary)]'
              }`}
            >
              {user.remaining_recovery_codes} recovery codes remaining
            </p>
            <p className="text-[var(--text-muted)]">One-time password reset keys</p>
          </div>
        </div>

        {/* Change Password */}
        <form onSubmit={handleChangePassword} className="space-y-3">
          <div className="flex items-center gap-2 text-sm font-medium text-[var(--text-primary)]">
            <KeyRound className="h-4 w-4 text-[var(--text-secondary)]" strokeWidth={1.6} />
            <span>Change password</span>
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <input
              type="password"
              autoComplete="current-password"
              placeholder="Current password"
              value={currentPassword}
              onChange={(e) => setCurrentPassword(e.target.value)}
              className="h-9 rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-3 text-xs text-[var(--text-primary)]"
            />
            <input
              type="password"
              autoComplete="new-password"
              placeholder="New password (8+)"
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              className="h-9 rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-3 text-xs text-[var(--text-primary)]"
            />
            <input
              type="password"
              autoComplete="new-password"
              placeholder="Confirm new"
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              className="h-9 rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-3 text-xs text-[var(--text-primary)]"
            />
          </div>
          <div className="flex justify-end">
            <button
              type="submit"
              disabled={changingPw || !currentPassword || !newPassword}
              className="h-8 rounded-lg bg-[var(--btn-primary-bg)] px-3.5 text-xs font-medium text-[var(--btn-primary-text)] hover:bg-[var(--btn-primary-hover)] disabled:opacity-45"
            >
              {changingPw ? 'Updating...' : 'Update password'}
            </button>
          </div>
        </form>

        {/* Regenerate Recovery Codes */}
        <form
          onSubmit={handleRegenerateCodes}
          className="space-y-3 border-t border-[var(--border)] pt-5"
        >
          <div className="flex items-center gap-2 text-sm font-medium text-[var(--text-primary)]">
            <RefreshCw className="h-4 w-4 text-[var(--text-secondary)]" strokeWidth={1.6} />
            <span>Regenerate recovery codes</span>
          </div>
          <p className="text-xs text-[var(--text-secondary)]">
            Replaces all remaining unused recovery codes with 8 fresh one-time codes.
          </p>
          <div className="flex flex-col sm:flex-row gap-2">
            <input
              type="password"
              autoComplete="current-password"
              placeholder="Confirm current password"
              value={regenPassword}
              onChange={(e) => setRegenPassword(e.target.value)}
              className="h-9 flex-1 rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-3 text-xs text-[var(--text-primary)]"
            />
            <button
              type="submit"
              disabled={regenerating || !regenPassword}
              className="h-9 rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-3.5 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--surface-hover)] disabled:opacity-45"
            >
              {regenerating ? 'Generating...' : 'Generate new codes'}
            </button>
          </div>
        </form>

        {/* Personal Data Export & Optional Sample Data */}
        <div className="space-y-3 border-t border-[var(--border)] pt-5">
          <div className="flex items-center gap-2 text-sm font-medium text-[var(--text-primary)]">
            <Database className="h-4 w-4 text-[var(--text-secondary)]" strokeWidth={1.6} />
            <span>Your private data</span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={exporting}
              onClick={handleExportOwnData}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-3.5 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--surface-hover)] disabled:opacity-50"
            >
              <Download className="h-3.5 w-3.5 text-[var(--text-secondary)]" strokeWidth={1.6} />
              <span>{exporting ? 'Exporting...' : 'Export my data (JSON)'}</span>
            </button>

            {accounts.length === 0 && (
              <button
                type="button"
                disabled={loadingSample}
                onClick={handleLoadSampleData}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-3.5 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--surface-hover)] disabled:opacity-50"
              >
                <span>{loadingSample ? 'Loading...' : 'Load optional sample data'}</span>
              </button>
            )}
          </div>
        </div>

        {/* Delete Account */}
        <form
          onSubmit={handleDeleteAccount}
          className="rounded-xl border border-[var(--danger)]/35 bg-[var(--danger-bg)]/70 p-4 space-y-3"
        >
          <div className="flex items-center gap-2 text-sm font-medium text-[var(--danger)]">
            <AlertTriangle className="h-4 w-4" strokeWidth={1.6} />
            <span>Delete account permanently</span>
          </div>
          <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
            Permanently deletes your user account, accounts, transactions, budgets, categories,
            imports, and sessions. This cannot be undone.
          </p>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <input
              type="text"
              placeholder={`Type "${user.username}" to confirm`}
              value={deleteConfirmText}
              onChange={(e) => setDeleteConfirmText(e.target.value)}
              className="h-9 rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-3 text-xs text-[var(--text-primary)]"
            />
            <input
              type="password"
              autoComplete="current-password"
              placeholder="Current password"
              value={deletePassword}
              onChange={(e) => setDeletePassword(e.target.value)}
              className="h-9 rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-3 text-xs text-[var(--text-primary)]"
            />
          </div>
          <div className="flex justify-end">
            <button
              type="submit"
              disabled={deleting || !deletePassword || !deleteConfirmText}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-[var(--danger)] px-3.5 text-xs font-medium text-white disabled:opacity-45"
            >
              <Trash2 className="h-3.5 w-3.5" strokeWidth={1.6} />
              <span>{deleting ? 'Deleting...' : 'Delete my account'}</span>
            </button>
          </div>
        </form>
      </div>
    </Modal>
  );
}
