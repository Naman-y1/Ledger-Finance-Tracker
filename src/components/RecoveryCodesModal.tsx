import { useState } from 'react';
import { Check, Copy, Download, ShieldAlert } from 'lucide-react';
import { useAuth } from '../lib/authContext';

export function RecoveryCodesModal() {
  const { pendingRecoveryCodes, acknowledgeRecoveryCodes, user } = useAuth();
  const [savedChecked, setSavedChecked] = useState(false);
  const [copied, setCopied] = useState(false);

  if (!pendingRecoveryCodes || pendingRecoveryCodes.length === 0) return null;

  const formattedText = [
    `Ledger Recovery Codes — @${user?.username ?? 'account'}`,
    `Generated: ${new Date().toISOString()}`,
    '',
    'Each code can be used once to reset your password without email or SMS.',
    'Keep these codes in a password manager or printed in a safe place.',
    '',
    ...pendingRecoveryCodes.map((c, idx) => `${idx + 1}. ${c}`),
  ].join('\n');

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(pendingRecoveryCodes.join('\n'));
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2500);
    } catch {
      // Clipboard blocked
    }
  };

  const handleDownload = () => {
    const blob = new Blob([formattedText], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `ledger-recovery-codes-${user?.username ?? 'account'}.txt`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Save your one-time recovery codes"
    >
      <div className="fixed inset-0 bg-black/55 backdrop-blur-[1px]" />
      <div className="relative z-10 w-full max-w-lg animate-fade-rise rounded-2xl border border-[var(--border-strong)] bg-[var(--surface)] shadow-[var(--shadow-modal)] p-6 space-y-5">
        <div className="flex items-start gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[var(--warning-bg)] text-[var(--warning)]">
            <ShieldAlert className="h-5 w-5" strokeWidth={1.6} />
          </div>
          <div>
            <h2 className="text-base font-semibold text-[var(--text-primary)]">
              Save your one-time recovery codes
            </h2>
            <p className="mt-1 text-xs leading-relaxed text-[var(--text-secondary)]">
              Ledger does not use email or SMS recovery. These 8 codes are shown only once.
              Store them safely to reset your password if you ever forget it.
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface-subtle)] p-4">
          {pendingRecoveryCodes.map((code) => (
            <div
              key={code}
              className="font-mono-num rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-center text-xs font-medium tracking-wider text-[var(--text-primary)] select-all"
            >
              {code}
            </div>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleCopy}
            className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-3.5 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--surface-hover)]"
          >
            {copied ? (
              <Check className="h-3.5 w-3.5 text-[var(--positive)]" strokeWidth={1.75} />
            ) : (
              <Copy className="h-3.5 w-3.5 text-[var(--text-secondary)]" strokeWidth={1.6} />
            )}
            <span>{copied ? 'Copied' : 'Copy all codes'}</span>
          </button>

          <button
            type="button"
            onClick={handleDownload}
            className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-3.5 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--surface-hover)]"
          >
            <Download className="h-3.5 w-3.5 text-[var(--text-secondary)]" strokeWidth={1.6} />
            <span>Download .txt</span>
          </button>
        </div>

        <label className="flex items-start gap-2.5 rounded-lg border border-[var(--border)] bg-[var(--surface-subtle)] px-3.5 py-2.5 cursor-pointer">
          <input
            type="checkbox"
            checked={savedChecked}
            onChange={(e) => setSavedChecked(e.target.checked)}
            className="mt-0.5 h-4 w-4 rounded accent-[var(--accent)]"
          />
          <span className="text-xs text-[var(--text-primary)] leading-relaxed">
            I have saved these recovery codes and understand they will not be shown again
          </span>
        </label>

        <div className="flex justify-end pt-1">
          <button
            type="button"
            disabled={!savedChecked}
            onClick={() => {
              setSavedChecked(false);
              acknowledgeRecoveryCodes();
            }}
            className="h-9 rounded-lg bg-[var(--btn-primary-bg)] px-4 text-sm font-medium text-[var(--btn-primary-text)] hover:bg-[var(--btn-primary-hover)] disabled:opacity-45"
          >
            Continue to Ledger
          </button>
        </div>
      </div>
    </div>
  );
}
