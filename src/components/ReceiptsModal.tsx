import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ExternalLink, FileText, Paperclip, Trash2, Upload } from 'lucide-react';
import type { ReceiptAttachment, TransactionDetail } from '@shared/types';
import { api, ApiError } from '../lib/api';
import { useLedger } from '../lib/ledgerContext';
import { useToast } from '../lib/toast';
import { Modal } from './ui/Modal';

interface ReceiptsModalProps {
  transaction: TransactionDetail | null;
  onClose: () => void;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function ReceiptsModal({ transaction, onClose }: ReceiptsModalProps) {
  const { formatMoney, formatDate, bumpRevision } = useLedger();
  const toast = useToast();
  const fileRef = useRef<HTMLInputElement | null>(null);

  const [items, setItems] = useState<ReceiptAttachment[]>([]);
  const [loading, setLoading] = useState(false);
  const [uploading, setUploading] = useState(false);

  const loadReceipts = useCallback(async () => {
    if (!transaction) return;
    setLoading(true);
    try {
      const res = await api.getTransactionReceipts(transaction.id);
      setItems(res.items);
    } catch {
      toast.error('Could not load receipts');
    } finally {
      setLoading(false);
    }
  }, [transaction, toast]);

  useEffect(() => {
    if (transaction) void loadReceipts();
  }, [transaction, loadReceipts]);

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !transaction) return;
    if (file.size > 5 * 1024 * 1024) {
      toast.error('Receipt must be 5 MB or smaller');
      return;
    }

    setUploading(true);
    const reader = new FileReader();
    reader.onload = async () => {
      try {
        const resultStr = String(reader.result ?? '');
        const commaIdx = resultStr.indexOf(',');
        const base64 = commaIdx >= 0 ? resultStr.slice(commaIdx + 1) : resultStr;
        await api.uploadReceipt(transaction.id, {
          filename: file.name,
          data_base64: base64,
        });
        toast.success(`Uploaded "${file.name}"`);
        await loadReceipts();
        bumpRevision();
      } catch (err) {
        toast.error(err instanceof ApiError ? err.message : 'Receipt upload failed');
      } finally {
        setUploading(false);
        if (fileRef.current) fileRef.current.value = '';
      }
    };
    reader.onerror = () => {
      setUploading(false);
      toast.error('Could not read file');
    };
    reader.readAsDataURL(file);
  };

  const handleDelete = async (id: string) => {
    try {
      await api.deleteReceipt(id);
      setItems((prev) => prev.filter((r) => r.id !== id));
      bumpRevision();
      toast.success('Receipt deleted');
    } catch {
      toast.error('Could not delete receipt');
    }
  };

  return (
    <Modal
      open={Boolean(transaction)}
      onClose={onClose}
      title="Receipt vault"
      subtitle={
        transaction
          ? `${transaction.merchant} · ${formatDate(transaction.date)} · ${formatMoney(
              transaction.amount_minor,
              transaction.account_currency
            )}`
          : undefined
      }
      maxWidthClass="max-w-lg"
    >
      {transaction && (
        <div className="space-y-4">
          <div className="rounded-xl border border-dashed border-[var(--border-strong)] bg-[var(--surface-subtle)] p-4 flex flex-col items-center text-center gap-2">
            <Paperclip className="h-5 w-5 text-[var(--text-muted)]" strokeWidth={1.6} />
            <p className="text-xs text-[var(--text-secondary)]">
              Upload JPEG, PNG, WebP, or PDF receipts (max 5 MB). Verified by file magic bytes and
              isolated per user.
            </p>
            <input
              ref={fileRef}
              type="file"
              accept="image/jpeg,image/png,image/webp,application/pdf"
              onChange={handleFileChange}
              className="hidden"
            />
            <button
              type="button"
              disabled={uploading}
              onClick={() => fileRef.current?.click()}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-[var(--btn-primary-bg)] px-3.5 text-xs font-medium text-[var(--btn-primary-text)] hover:bg-[var(--btn-primary-hover)] disabled:opacity-50"
            >
              <Upload className="h-3.5 w-3.5" strokeWidth={1.6} />
              <span>{uploading ? 'Uploading...' : 'Attach receipt'}</span>
            </button>
          </div>

          {loading ? (
            <p className="py-6 text-center text-xs text-[var(--text-muted)]">Loading receipts...</p>
          ) : items.length === 0 ? (
            <p className="py-4 text-center text-xs text-[var(--text-muted)]">
              No receipts attached to this transaction yet.
            </p>
          ) : (
            <div className="space-y-2.5">
              {items.map((r) => {
                const fileUrl = api.getReceiptFileUrl(r.id);
                const isImage = r.mime_type.startsWith('image/');
                return (
                  <div
                    key={r.id}
                    className="flex items-center justify-between gap-3 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      {isImage ? (
                        <img
                          src={fileUrl}
                          alt={r.original_filename}
                          className="h-12 w-12 rounded-lg border border-[var(--border)] object-cover shrink-0"
                        />
                      ) : (
                        <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-lg border border-[var(--border)] bg-[var(--surface-subtle)] text-[var(--text-secondary)]">
                          <FileText className="h-5 w-5" strokeWidth={1.6} />
                        </div>
                      )}
                      <div className="min-w-0">
                        <p className="truncate text-xs font-medium text-[var(--text-primary)]">
                          {r.original_filename}
                        </p>
                        <p className="font-mono-num text-[11px] text-[var(--text-muted)]">
                          {formatBytes(r.size_bytes)} · {r.mime_type}
                        </p>
                      </div>
                    </div>

                    <div className="flex items-center gap-1 shrink-0">
                      <a
                        href={fileUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="rounded-md p-1.5 text-[var(--text-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
                        title="Open receipt"
                      >
                        <ExternalLink className="h-3.5 w-3.5" strokeWidth={1.6} />
                      </a>
                      <button
                        type="button"
                        onClick={() => void handleDelete(r.id)}
                        className="rounded-md p-1.5 text-[var(--text-muted)] hover:bg-[var(--danger-bg)] hover:text-[var(--danger)]"
                        title="Delete receipt"
                      >
                        <Trash2 className="h-3.5 w-3.5" strokeWidth={1.6} />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </Modal>
  );
}
