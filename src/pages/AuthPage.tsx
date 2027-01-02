import React, { useEffect, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { ArrowLeft, KeyRound, Moon, ShieldCheck, Smartphone, Sun } from 'lucide-react';
import type { SupportedCurrency } from '@shared/types';
import { DEFAULT_CURRENCY, SUPPORTED_CURRENCIES } from '@shared/money';
import { useAuth } from '../lib/authContext';
import { useTheme } from '../lib/theme';
import { useToast } from '../lib/toast';
import { ApiError } from '../lib/api';

type AuthMode = 'login' | 'signup' | 'reset';

export function AuthPage({ initialMode = 'login' }: { initialMode?: AuthMode }) {
  const { login, verify2faLogin, signup, resetPassword } = useAuth();
  const { theme, toggleTheme } = useTheme();
  const toast = useToast();
  const navigate = useNavigate();
  const location = useLocation();
  const redirectTarget =
    (location.state as { from?: string } | null)?.from || '/dashboard';

  const [mode, setMode] = useState<AuthMode>(initialMode);
  const [identifier, setIdentifier] = useState('');
  const [username, setUsername] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [recoveryCode, setRecoveryCode] = useState('');
  const [currency, setCurrency] = useState<SupportedCurrency>(DEFAULT_CURRENCY);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  // 2FA challenge step
  const [challengeToken, setChallengeToken] = useState<string | null>(null);
  const [twoFaCode, setTwoFaCode] = useState('');

  useEffect(() => {
    setMode(initialMode);
    setError('');
    setChallengeToken(null);
    setTwoFaCode('');
  }, [initialMode]);

  const switchMode = (next: AuthMode) => {
    setMode(next);
    setError('');
    setPassword('');
    setConfirmPassword('');
    setRecoveryCode('');
    setChallengeToken(null);
    setTwoFaCode('');
    const targetPath =
      next === 'login' ? '/login' : next === 'signup' ? '/signup' : '/reset-password';
    if (location.pathname !== targetPath) {
      navigate(targetPath, { replace: true, state: location.state });
    }
  };

  const handle2faSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!challengeToken) return;
    if (!twoFaCode.trim()) {
      setError('Enter your 6-digit authenticator code or a one-time recovery code');
      return;
    }

    setError('');
    setSubmitting(true);
    try {
      const res = await verify2faLogin(challengeToken, twoFaCode.trim());
      toast.success(res.usedRecoveryCode ? 'Signed in using one-time recovery code' : 'Signed in');
      navigate(redirectTarget, { replace: true });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Two-factor verification failed');
    } finally {
      setSubmitting(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');

    if (mode === 'signup') {
      if (!username.trim()) {
        setError('Username is required');
        return;
      }
      if (!email.trim() || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
        setError('Enter a valid email address');
        return;
      }
      if (password.length < 8) {
        setError('Password must be at least 8 characters');
        return;
      }
      if (password !== confirmPassword) {
        setError('Passwords do not match');
        return;
      }
    } else if (!identifier.trim()) {
      setError('Email or username is required');
      return;
    }

    if (mode === 'reset') {
      if (!recoveryCode.trim()) {
        setError('Enter one of your saved recovery codes');
        return;
      }
      if (password.length < 8) {
        setError('New password must be at least 8 characters');
        return;
      }
      if (password !== confirmPassword) {
        setError('Passwords do not match');
        return;
      }
    }

    setSubmitting(true);
    try {
      if (mode === 'login') {
        const res = await login(identifier.trim(), password);
        if (res.requires2fa && res.challengeToken) {
          setChallengeToken(res.challengeToken);
          setTwoFaCode('');
          return;
        }
        toast.success('Signed in');
      } else if (mode === 'signup') {
        await signup(username.trim(), email.trim(), password, currency);
        toast.success('Account created');
      } else {
        const remaining = await resetPassword(identifier.trim(), recoveryCode.trim(), password);
        toast.success(`Password reset (${remaining} recovery codes remaining)`);
      }
      navigate(redirectTarget, { replace: true });
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : 'Authentication request failed';
      setError(msg);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen flex flex-col bg-[var(--bg)] text-[var(--text-primary)] px-4 py-8">
      <div className="mx-auto flex w-full max-w-md items-center justify-between mb-8">
        <Link to="/" className="flex items-center gap-2.5 group">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-[var(--btn-primary-bg)] text-[var(--btn-primary-text)]">
            <span className="font-mono-num text-xs font-semibold">L</span>
          </div>
          <span className="text-base font-semibold tracking-tight group-hover:opacity-85">
            Ledger
          </span>
        </Link>

        <div className="flex items-center gap-2">
          <Link
            to="/"
            className="inline-flex h-9 items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
          >
            <ArrowLeft className="h-3.5 w-3.5" strokeWidth={1.6} />
            <span>Home</span>
          </Link>
          <button
            type="button"
            onClick={toggleTheme}
            className="flex h-9 w-9 items-center justify-center rounded-lg border border-[var(--border)] bg-[var(--surface)] text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
            aria-label="Toggle color theme"
          >
            {theme === 'dark' ? (
              <Sun className="h-4 w-4" strokeWidth={1.6} />
            ) : (
              <Moon className="h-4 w-4" strokeWidth={1.6} />
            )}
          </button>
        </div>
      </div>

      <div className="mx-auto w-full max-w-md flex-1 flex flex-col justify-center">
        <div className="animate-fade-rise rounded-2xl border border-[var(--border-strong)] bg-[var(--surface)] p-6 sm:p-7 shadow-[var(--shadow-sm)] space-y-6">
          {challengeToken ? (
            <>
              <div className="space-y-1">
                <div className="flex items-center gap-2 text-sm font-medium text-[var(--text-secondary)]">
                  <Smartphone className="h-4 w-4" strokeWidth={1.6} />
                  <span>Two-factor verification</span>
                </div>
                <h1 className="text-xl font-semibold tracking-tight text-[var(--text-primary)]">
                  Enter authenticator code
                </h1>
                <p className="text-sm text-[var(--text-secondary)]">
                  Open your authenticator app for{' '}
                  {identifier.trim().includes('@') ? identifier.trim() : `@${identifier.trim()}`} or
                  enter one of your saved recovery codes
                </p>
              </div>

              <form onSubmit={handle2faSubmit} className="space-y-4">
                <div>
                  <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1.5">
                    6-digit code or recovery code
                  </label>
                  <input
                    type="text"
                    autoFocus
                    autoComplete="one-time-code"
                    placeholder="123456 or XXXX-XXXX-XXXX-XXXX"
                    value={twoFaCode}
                    onChange={(e) => setTwoFaCode(e.target.value)}
                    className="font-mono-num h-11 w-full rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-3 text-base tracking-widest text-[var(--text-primary)] placeholder:tracking-normal placeholder:text-sm placeholder:text-[var(--text-muted)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                  />
                </div>

                {error && (
                  <p className="rounded-lg bg-[var(--danger-bg)] px-3 py-2 text-xs text-[var(--danger)]">
                    {error}
                  </p>
                )}

                <button
                  type="submit"
                  disabled={submitting}
                  className="h-10 w-full rounded-lg bg-[var(--btn-primary-bg)] text-sm font-medium text-[var(--btn-primary-text)] transition-colors hover:bg-[var(--btn-primary-hover)] disabled:opacity-50"
                >
                  {submitting ? 'Verifying...' : 'Verify and sign in'}
                </button>
              </form>

              <div className="border-t border-[var(--border)] pt-4 flex items-center justify-between text-xs text-[var(--text-secondary)]">
                <button
                  type="button"
                  onClick={() => {
                    setChallengeToken(null);
                    setTwoFaCode('');
                    setError('');
                  }}
                  className="font-medium text-[var(--text-primary)] hover:underline"
                >
                  Back to password
                </button>
              </div>
            </>
          ) : (
            <>
              <div>
                <h1 className="text-xl font-semibold tracking-tight text-[var(--text-primary)]">
                  {mode === 'login'
                    ? 'Sign in to your ledger'
                    : mode === 'signup'
                      ? 'Create a private account'
                      : 'Reset password with recovery code'}
                </h1>
                <p className="mt-1 text-sm text-[var(--text-secondary)]">
                  {mode === 'login'
                    ? 'Accounts, budgets, and transactions are isolated per user'
                    : mode === 'signup'
                      ? 'Starts with default categories and an empty tracker'
                      : 'Enter one of the one-time codes saved during signup'}
                </p>
              </div>

              {mode !== 'reset' && (
                <div className="grid grid-cols-2 gap-1 rounded-lg border border-[var(--border)] bg-[var(--surface-subtle)] p-1">
                  <button
                    type="button"
                    onClick={() => switchMode('login')}
                    className={`h-8 rounded-md text-sm font-medium transition-colors ${
                      mode === 'login'
                        ? 'bg-[var(--surface)] text-[var(--text-primary)] border border-[var(--border)] shadow-[var(--shadow-sm)]'
                        : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    Sign in
                  </button>
                  <button
                    type="button"
                    onClick={() => switchMode('signup')}
                    className={`h-8 rounded-md text-sm font-medium transition-colors ${
                      mode === 'signup'
                        ? 'bg-[var(--surface)] text-[var(--text-primary)] border border-[var(--border)] shadow-[var(--shadow-sm)]'
                        : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    Sign up
                  </button>
                </div>
              )}

              <form onSubmit={handleSubmit} className="space-y-4">
                {mode === 'signup' ? (
                  <>
                    <div>
                      <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1.5">
                        Username
                      </label>
                      <input
                        type="text"
                        autoFocus
                        autoComplete="username"
                        placeholder="yourname"
                        value={username}
                        onChange={(e) => setUsername(e.target.value)}
                        className="h-10 w-full rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-3 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1.5">
                        Email
                      </label>
                      <input
                        type="email"
                        autoComplete="email"
                        placeholder="you@example.com"
                        value={email}
                        onChange={(e) => setEmail(e.target.value)}
                        className="h-10 w-full rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-3 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                      />
                    </div>
                  </>
                ) : (
                  <div>
                    <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1.5">
                      Email or username
                    </label>
                    <input
                      type="text"
                      autoFocus
                      autoComplete="username"
                      placeholder="you@example.com or yourname"
                      value={identifier}
                      onChange={(e) => setIdentifier(e.target.value)}
                      className="h-10 w-full rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-3 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                    />
                  </div>
                )}

                {mode === 'reset' && (
                  <div>
                    <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1.5">
                      One-time recovery code
                    </label>
                    <input
                      type="text"
                      placeholder="XXXX-XXXX-XXXX-XXXX"
                      value={recoveryCode}
                      onChange={(e) => setRecoveryCode(e.target.value)}
                      className="font-mono-num h-10 w-full rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-3 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                    />
                  </div>
                )}

                <div>
                  <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1.5">
                    {mode === 'reset' ? 'New password' : 'Password'}
                  </label>
                  <input
                    type="password"
                    autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                    placeholder={mode === 'login' ? 'Enter password' : 'Minimum 8 characters'}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    className="h-10 w-full rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-3 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                  />
                </div>

                {(mode === 'signup' || mode === 'reset') && (
                  <div>
                    <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1.5">
                      Confirm password
                    </label>
                    <input
                      type="password"
                      autoComplete="new-password"
                      placeholder="Re-enter password"
                      value={confirmPassword}
                      onChange={(e) => setConfirmPassword(e.target.value)}
                      className="h-10 w-full rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-3 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                    />
                  </div>
                )}

                {mode === 'signup' && (
                  <div>
                    <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1.5">
                      Default currency
                    </label>
                    <select
                      value={currency}
                      onChange={(e) => setCurrency(e.target.value as SupportedCurrency)}
                      className="h-10 w-full rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-3 text-sm text-[var(--text-primary)]"
                    >
                      {SUPPORTED_CURRENCIES.map((c) => (
                        <option key={c.code} value={c.code}>
                          {c.code} — {c.name} ({c.symbol})
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                {error && (
                  <p className="rounded-lg bg-[var(--danger-bg)] px-3 py-2 text-xs text-[var(--danger)]">
                    {error}
                  </p>
                )}

                <button
                  type="submit"
                  disabled={submitting}
                  className="h-10 w-full rounded-lg bg-[var(--btn-primary-bg)] text-sm font-medium text-[var(--btn-primary-text)] transition-colors hover:bg-[var(--btn-primary-hover)] disabled:opacity-50"
                >
                  {submitting
                    ? 'Please wait...'
                    : mode === 'login'
                      ? 'Sign in'
                      : mode === 'signup'
                        ? 'Create account'
                        : 'Reset password & sign in'}
                </button>
              </form>

              <div className="border-t border-[var(--border)] pt-4 flex items-center justify-between text-xs text-[var(--text-secondary)]">
                {mode === 'reset' ? (
                  <button
                    type="button"
                    onClick={() => switchMode('login')}
                    className="font-medium text-[var(--text-primary)] hover:underline"
                  >
                    Back to sign in
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => switchMode('reset')}
                    className="inline-flex items-center gap-1.5 hover:text-[var(--text-primary)]"
                  >
                    <KeyRound className="h-3.5 w-3.5" strokeWidth={1.6} />
                    <span>Forgot password? Use recovery code</span>
                  </button>
                )}
              </div>
            </>
          )}
        </div>

        <p className="mt-5 flex items-center justify-center gap-1.5 text-xs text-[var(--text-muted)]">
          <ShieldCheck className="h-3.5 w-3.5" strokeWidth={1.6} />
          <span>Passwords hashed with scrypt · httpOnly SameSite=Strict sessions · Optional TOTP 2FA</span>
        </p>
      </div>
    </div>
  );
}
