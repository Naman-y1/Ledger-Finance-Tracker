import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Check,
  Copy,
  Database,
  Download,
  History,
  KeyRound,
  Mail,
  Monitor,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  Trash2,
} from 'lucide-react';
import type { ActiveSessionInfo, AuditLogEntry, TotpSetupResponse } from '@shared/types';
import { Modal } from './ui/Modal';
import { useAuth } from '../lib/authContext';
import { useLedger } from '../lib/ledgerContext';
import { api, ApiError } from '../lib/api';
import { useToast } from '../lib/toast';

interface AccountSecurityModalProps {
  open: boolean;
  onClose: () => void;
}

type SecurityTab = 'security' | 'sessions' | 'twofa' | 'audit' | 'data';

const AUDIT_LABELS: Record<string, string> = {
  signup: 'Account created',
  email_added: 'Email added',
  login_success: 'Signed in',
  login_failed: 'Failed sign-in',
  login_2fa_failed: 'Failed 2FA check',
  logout: 'Signed out',
  password_changed: 'Password updated',
  password_reset: 'Password reset',
  recovery_codes_regenerated: 'Recovery codes regenerated',
  session_revoked: 'Session revoked',
  totp_enabled: '2FA enabled',
  totp_disabled: '2FA disabled',
  data_exported: 'Data exported',
};

export function AccountSecurityModal({ open, onClose }: AccountSecurityModalProps) {
  const { user, setUser, showRecoveryCodes, clearClientSession } = useAuth();
  const { accounts, bumpRevision } = useLedger();
  const toast = useToast();

  const [tab, setTab] = useState<SecurityTab>('security');

  // Add email (shown only when account has no email yet)
  const [newEmail, setNewEmail] = useState('');
  const [savingEmail, setSavingEmail] = useState(false);

  // Change password state
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [changingPw, setChangingPw] = useState(false);

  // Regenerate recovery codes state
  const [regenPassword, setRegenPassword] = useState('');
  const [regenerating, setRegenerating] = useState(false);

  // Active Sessions
  const [sessions, setSessions] = useState<ActiveSessionInfo[]>([]);
  const [loadingSessions, setLoadingSessions] = useState(false);
  const [revokingId, setRevokingId] = useState<string | null>(null);

  // TOTP 2FA
  const [totpSetup, setTotpSetup] = useState<TotpSetupResponse | null>(null);
  const [settingUpTotp, setSettingUpTotp] = useState(false);
  const [totpVerifyCode, setTotpVerifyCode] = useState('');
  const [verifyingTotp, setVerifyingTotp] = useState(false);
  const [copiedSecret, setCopiedSecret] = useState(false);
  const [disablePw, setDisablePw] = useState('');
  const [disableCode, setDisableCode] = useState('');
  const [disablingTotp, setDisablingTotp] = useState(false);

  // Audit Log
  const [auditLogs, setAuditLogs] = useState<AuditLogEntry[]>([]);
  const [loadingAudit, setLoadingAudit] = useState(false);

  // Personal export & opt-in sample data
  const [exporting, setExporting] = useState(false);
  const [loadingSample, setLoadingSample] = useState(false);

  // Delete account state
  const [deletePassword, setDeletePassword] = useState('');
  const [deleteConfirmText, setDeleteConfirmText] = useState('');
  const [deleting, setDeleting] = useState(false);

  const loadSessions = useCallback(async () => {
    setLoadingSessions(true);
    try {
      const res = await api.getSessions();
      setSessions(res.items);
    } catch {
      toast.error('Could not load active sessions');
    } finally {
      setLoadingSessions(false);
    }
  }, [toast]);

  const loadAuditLogs = useCallback(async () => {
    setLoadingAudit(true);
    try {
      const res = await api.getAuditLogs(60);
      setAuditLogs(res.items);
    } catch {
      toast.error('Could not load security audit log');
    } finally {
      setLoadingAudit(false);
    }
  }, [toast]);

  useEffect(() => {
    if (!open) return;
    if (tab === 'sessions') void loadSessions();
    if (tab === 'audit') void loadAuditLogs();
  }, [open, tab, loadSessions, loadAuditLogs]);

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

  const handleAddEmail = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = newEmail.trim();
    if (!cleaned || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleaned)) {
      toast.error('Enter a valid email address');
      return;
    }

    setSavingEmail(true);
    try {
      const res = await api.addEmail({ email: cleaned });
      setUser(res.user);
      setNewEmail('');
      toast.success('Email address added');
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'Could not add email address');
    } finally {
      setSavingEmail(false);
    }
  };

  const handleRevokeSession = async (id: string) => {
    setRevokingId(id);
    try {
      await api.revokeSession(id);
      setSessions((prev) => prev.filter((s) => s.id !== id));
      toast.success('Session revoked');
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'Could not revoke session');
    } finally {
      setRevokingId(null);
    }
  };

  const handleStartTotpSetup = async () => {
    setSettingUpTotp(true);
    try {
      const setup = await api.setup2fa();
      setTotpSetup(setup);
      setTotpVerifyCode('');
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'Could not start 2FA setup');
    } finally {
      setSettingUpTotp(false);
    }
  };

  const handleVerifyTotp = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!totpVerifyCode.trim()) return;
    setVerifyingTotp(true);
    try {
      const res = await api.verify2fa({ code: totpVerifyCode.trim() });
      setUser(res.user);
      setTotpSetup(null);
      setTotpVerifyCode('');
      toast.success('Two-factor authentication enabled');
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'Invalid authenticator code');
    } finally {
      setVerifyingTotp(false);
    }
  };

  const handleDisableTotp = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!disablePw || !disableCode.trim()) {
      toast.error('Enter both your password and an authenticator or recovery code');
      return;
    }
    setDisablingTotp(true);
    try {
      const res = await api.disable2fa({ password: disablePw, code: disableCode.trim() });
      setUser(res.user);
      setDisablePw('');
      setDisableCode('');
      toast.success('Two-factor authentication disabled');
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'Could not disable 2FA');
    } finally {
      setDisablingTotp(false);
    }
  };

  const handleCopySecret = async () => {
    if (!totpSetup) return;
    try {
      await navigator.clipboard.writeText(totpSetup.secret);
      setCopiedSecret(true);
      setTimeout(() => setCopiedSecret(false), 1800);
    } catch {
      toast.error('Could not copy secret');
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

  const tabs: Array<{ id: SecurityTab; label: string }> = [
    { id: 'security', label: 'Password' },
    { id: 'sessions', label: 'Sessions' },
    { id: 'twofa', label: user.totp_enabled ? '2FA (On)' : '2FA' },
    { id: 'audit', label: 'Audit log' },
    { id: 'data', label: 'Data' },
  ];

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={`Account & security — @${user.username}`}
      subtitle={
        user.email
          ? `${user.email} · Manage password, active devices, 2FA, audit log, and data`
          : 'Manage password, active devices, authenticator 2FA, security audit log, and data'
      }
      maxWidthClass="max-w-2xl"
    >
      <div className="space-y-5">
        {/* Tab selector */}
        <div className="flex flex-wrap gap-1 rounded-lg border border-[var(--border)] bg-[var(--surface-subtle)] p-1">
          {tabs.map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setTab(t.id)}
              className={`h-8 flex-1 min-w-[78px] rounded-md px-2.5 text-xs font-medium transition-colors ${
                tab === t.id
                  ? 'bg-[var(--surface)] text-[var(--text-primary)] border border-[var(--border)] shadow-[var(--shadow-sm)]'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        {/* Password & Recovery Codes Tab */}
        {tab === 'security' && (
          <div className="space-y-6">
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--border)] bg-[var(--surface-subtle)] px-4 py-3 text-xs">
              <div>
                <p className="font-medium text-[var(--text-primary)]">@{user.username}</p>
                <p className="text-[var(--text-muted)]">
                  Created {new Date(user.created_at).toLocaleDateString()} · 2FA{' '}
                  {user.totp_enabled ? 'enabled' : 'disabled'}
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
                <p className="text-[var(--text-muted)]">Used for password reset & 2FA backup</p>
              </div>
            </div>

            {!user.email && (
              <form
                onSubmit={handleAddEmail}
                className="space-y-3 rounded-xl border border-[var(--border-strong)] bg-[var(--surface-subtle)] p-4"
              >
                <div className="flex items-center gap-2 text-sm font-medium text-[var(--text-primary)]">
                  <Mail className="h-4 w-4 text-[var(--text-secondary)]" strokeWidth={1.6} />
                  <span>Add email address</span>
                </div>
                <p className="text-xs text-[var(--text-secondary)]">
                  No email is linked to this account yet. Add one to sign in with either your email
                  or username.
                </p>
                <div className="flex flex-col sm:flex-row gap-2">
                  <input
                    type="email"
                    autoComplete="email"
                    placeholder="you@example.com"
                    value={newEmail}
                    onChange={(e) => setNewEmail(e.target.value)}
                    className="h-9 flex-1 rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-3 text-xs text-[var(--text-primary)]"
                  />
                  <button
                    type="submit"
                    disabled={savingEmail || !newEmail.trim()}
                    className="h-9 rounded-lg bg-[var(--btn-primary-bg)] px-3.5 text-xs font-medium text-[var(--btn-primary-text)] hover:bg-[var(--btn-primary-hover)] disabled:opacity-45"
                  >
                    {savingEmail ? 'Saving...' : 'Save email'}
                  </button>
                </div>
              </form>
            )}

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
          </div>
        )}

        {/* Active Sessions Manager Tab */}
        {tab === 'sessions' && (
          <div className="space-y-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-sm font-medium text-[var(--text-primary)]">
                <Monitor className="h-4 w-4 text-[var(--text-secondary)]" strokeWidth={1.6} />
                <span>Active sessions</span>
              </div>
              <button
                type="button"
                onClick={() => void loadSessions()}
                disabled={loadingSessions}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-2.5 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
              >
                <RefreshCw className="h-3.5 w-3.5" strokeWidth={1.6} />
                <span>Refresh</span>
              </button>
            </div>

            <p className="text-xs text-[var(--text-secondary)]">
              Devices currently signed in to your account. Revoke any unrecognized browser immediately.
            </p>

            {loadingSessions ? (
              <div className="py-8 text-center text-xs text-[var(--text-muted)]">
                Loading sessions...
              </div>
            ) : sessions.length === 0 ? (
              <div className="py-8 text-center text-xs text-[var(--text-muted)]">
                No active sessions found
              </div>
            ) : (
              <div className="divide-y divide-[var(--border)] rounded-xl border border-[var(--border)] overflow-hidden">
                {sessions.map((s) => (
                  <div
                    key={s.id}
                    className="flex flex-wrap items-center justify-between gap-3 bg-[var(--surface)] px-4 py-3 text-xs"
                  >
                    <div className="min-w-0 space-y-0.5">
                      <div className="flex items-center gap-2">
                        <span className="font-medium text-[var(--text-primary)]">
                          {s.device_label}
                        </span>
                        {s.is_current && (
                          <span className="rounded bg-[var(--positive-bg)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--positive)]">
                            Current
                          </span>
                        )}
                      </div>
                      <p className="font-mono-num text-[11px] text-[var(--text-muted)]">
                        IP {s.ip_address || 'unknown'} · Last active{' '}
                        {new Date(s.last_seen_at).toLocaleString()}
                      </p>
                    </div>
                    {!s.is_current && (
                      <button
                        type="button"
                        disabled={revokingId === s.id}
                        onClick={() => void handleRevokeSession(s.id)}
                        className="h-7 rounded-md border border-[var(--danger)]/40 px-2.5 text-xs font-medium text-[var(--danger)] hover:bg-[var(--danger-bg)] disabled:opacity-50"
                      >
                        {revokingId === s.id ? 'Revoking...' : 'Revoke'}
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Optional TOTP 2FA Tab */}
        {tab === 'twofa' && (
          <div className="space-y-5">
            {user.totp_enabled ? (
              <>
                <div className="flex items-start gap-3 rounded-xl border border-[var(--positive)]/35 bg-[var(--positive-bg)]/60 p-4 text-xs">
                  <ShieldCheck className="h-4 w-4 shrink-0 text-[var(--positive)] mt-0.5" strokeWidth={1.6} />
                  <div className="space-y-1">
                    <p className="font-medium text-[var(--text-primary)]">
                      Authenticator 2FA is active
                    </p>
                    <p className="text-[var(--text-secondary)]">
                      Sign-ins require a 6-digit code from your authenticator app. Your{' '}
                      <span className="font-mono-num font-medium">{user.remaining_recovery_codes}</span>{' '}
                      remaining recovery codes act as backup codes if you lose your device.
                    </p>
                  </div>
                </div>

                <form onSubmit={handleDisableTotp} className="space-y-3 border-t border-[var(--border)] pt-4">
                  <p className="text-sm font-medium text-[var(--text-primary)]">
                    Disable two-factor authentication
                  </p>
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <input
                      type="password"
                      autoComplete="current-password"
                      placeholder="Current password"
                      value={disablePw}
                      onChange={(e) => setDisablePw(e.target.value)}
                      className="h-9 rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-3 text-xs text-[var(--text-primary)]"
                    />
                    <input
                      type="text"
                      placeholder="6-digit code or recovery code"
                      value={disableCode}
                      onChange={(e) => setDisableCode(e.target.value)}
                      className="font-mono-num h-9 rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-3 text-xs text-[var(--text-primary)]"
                    />
                  </div>
                  <div className="flex justify-end">
                    <button
                      type="submit"
                      disabled={disablingTotp || !disablePw || !disableCode}
                      className="h-8 rounded-lg border border-[var(--danger)]/45 bg-[var(--danger-bg)] px-3.5 text-xs font-medium text-[var(--danger)] disabled:opacity-45"
                    >
                      {disablingTotp ? 'Disabling...' : 'Disable 2FA'}
                    </button>
                  </div>
                </form>
              </>
            ) : (
              <>
                <div className="flex items-start gap-3 rounded-xl border border-[var(--border)] bg-[var(--surface-subtle)] p-4 text-xs">
                  <Smartphone className="h-4 w-4 shrink-0 text-[var(--text-secondary)] mt-0.5" strokeWidth={1.6} />
                  <div className="space-y-1">
                    <p className="font-medium text-[var(--text-primary)]">
                      Protect your ledger with an authenticator app
                    </p>
                    <p className="text-[var(--text-secondary)]">
                      Works with Google Authenticator, Authy, 1Password, or any RFC 6238 TOTP app.
                      Your existing recovery codes automatically serve as backup codes.
                    </p>
                  </div>
                </div>

                {!totpSetup ? (
                  <div>
                    <button
                      type="button"
                      disabled={settingUpTotp}
                      onClick={() => void handleStartTotpSetup()}
                      className="h-9 rounded-lg bg-[var(--btn-primary-bg)] px-4 text-xs font-medium text-[var(--btn-primary-text)] hover:bg-[var(--btn-primary-hover)] disabled:opacity-50"
                    >
                      {settingUpTotp ? 'Preparing QR code...' : 'Set up authenticator app'}
                    </button>
                  </div>
                ) : (
                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-[180px_1fr] items-start rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
                    <div className="flex flex-col items-center gap-2">
                      <img
                        src={`data:image/svg+xml;utf8,${encodeURIComponent(totpSetup.qr_svg)}`}
                        alt="Authenticator QR code"
                        className="h-40 w-40 rounded-lg border border-[var(--border)] bg-white p-1.5"
                      />
                      <span className="text-[11px] text-[var(--text-muted)]">Scan in your app</span>
                    </div>

                    <form onSubmit={handleVerifyTotp} className="space-y-3">
                      <div>
                        <p className="text-xs font-medium text-[var(--text-secondary)] mb-1">
                          Or enter setup key manually
                        </p>
                        <div className="flex items-center gap-2">
                          <code className="font-mono-num flex-1 truncate rounded-md border border-[var(--border)] bg-[var(--surface-subtle)] px-2.5 py-1.5 text-xs text-[var(--text-primary)]">
                            {totpSetup.secret}
                          </code>
                          <button
                            type="button"
                            onClick={() => void handleCopySecret()}
                            className="inline-flex h-8 items-center gap-1 rounded-md border border-[var(--border-strong)] px-2.5 text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                          >
                            {copiedSecret ? (
                              <Check className="h-3.5 w-3.5 text-[var(--positive)]" strokeWidth={1.6} />
                            ) : (
                              <Copy className="h-3.5 w-3.5" strokeWidth={1.6} />
                            )}
                            <span>{copiedSecret ? 'Copied' : 'Copy'}</span>
                          </button>
                        </div>
                      </div>

                      <div>
                        <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                          Enter 6-digit code to verify
                        </label>
                        <input
                          type="text"
                          inputMode="numeric"
                          maxLength={8}
                          placeholder="123456"
                          value={totpVerifyCode}
                          onChange={(e) => setTotpVerifyCode(e.target.value)}
                          className="font-mono-num h-9 w-full rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-3 text-sm tracking-widest text-[var(--text-primary)]"
                        />
                      </div>

                      <div className="flex items-center gap-2">
                        <button
                          type="submit"
                          disabled={verifyingTotp || totpVerifyCode.trim().length < 6}
                          className="h-9 rounded-lg bg-[var(--btn-primary-bg)] px-4 text-xs font-medium text-[var(--btn-primary-text)] hover:bg-[var(--btn-primary-hover)] disabled:opacity-45"
                        >
                          {verifyingTotp ? 'Verifying...' : 'Verify and enable 2FA'}
                        </button>
                        <button
                          type="button"
                          onClick={() => setTotpSetup(null)}
                          className="h-9 rounded-lg px-3 text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                        >
                          Cancel
                        </button>
                      </div>
                    </form>
                  </div>
                )}
              </>
            )}
          </div>
        )}

        {/* Read-only Security Audit Log Tab */}
        {tab === 'audit' && (
          <div className="space-y-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-sm font-medium text-[var(--text-primary)]">
                <History className="h-4 w-4 text-[var(--text-secondary)]" strokeWidth={1.6} />
                <span>Security audit log</span>
              </div>
              <button
                type="button"
                onClick={() => void loadAuditLogs()}
                disabled={loadingAudit}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-2.5 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
              >
                <RefreshCw className="h-3.5 w-3.5" strokeWidth={1.6} />
                <span>Refresh</span>
              </button>
            </div>

            {loadingAudit ? (
              <div className="py-8 text-center text-xs text-[var(--text-muted)]">
                Loading security history...
              </div>
            ) : auditLogs.length === 0 ? (
              <div className="py-8 text-center text-xs text-[var(--text-muted)]">
                No security events recorded yet
              </div>
            ) : (
              <div className="max-h-72 overflow-y-auto divide-y divide-[var(--border)] rounded-xl border border-[var(--border)]">
                {auditLogs.map((entry) => {
                  const isWarn = entry.event_type.includes('failed');
                  return (
                    <div
                      key={entry.id}
                      className="flex flex-wrap items-center justify-between gap-2 bg-[var(--surface)] px-3.5 py-2.5 text-xs"
                    >
                      <div className="min-w-0 space-y-0.5">
                        <div className="flex items-center gap-2">
                          <span
                            className={`inline-block h-1.5 w-1.5 rounded-full ${
                              isWarn ? 'bg-[var(--danger)]' : 'bg-[var(--positive)]'
                            }`}
                          />
                          <span className="font-medium text-[var(--text-primary)]">
                            {AUDIT_LABELS[entry.event_type] ?? entry.event_type}
                          </span>
                          {entry.detail && (
                            <span className="truncate text-[var(--text-secondary)]">
                              — {entry.detail}
                            </span>
                          )}
                        </div>
                        <p className="font-mono-num text-[11px] text-[var(--text-muted)]">
                          IP {entry.ip_address || 'unknown'}
                        </p>
                      </div>
                      <span className="font-mono-num text-[11px] text-[var(--text-muted)] shrink-0">
                        {new Date(entry.created_at).toLocaleString()}
                      </span>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* Data & Danger Zone Tab */}
        {tab === 'data' && (
          <div className="space-y-6">
            <div className="space-y-3">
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

            <form
              onSubmit={handleDeleteAccount}
              className="rounded-xl border border-[var(--danger)]/35 bg-[var(--danger-bg)]/70 p-4 space-y-3"
            >
              <div className="flex items-center gap-2 text-sm font-medium text-[var(--danger)]">
                <AlertTriangle className="h-4 w-4" strokeWidth={1.6} />
                <span>Delete account permanently</span>
              </div>
              <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
                Permanently deletes your user account, accounts, transactions, splits, uploaded
                receipts, budgets, goals, recurring rules, and sessions. This cannot be undone.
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
        )}
      </div>
    </Modal>
  );
}
