import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { DB } from '../db/database.js';
import type { ReceiptAttachment } from '../../shared/types.js';

export const MAX_RECEIPT_BYTES = 5 * 1024 * 1024; // 5 MB
export const MAX_RECEIPTS_PER_TRANSACTION = 10;
export const MAX_USER_RECEIPT_STORAGE_BYTES = 100 * 1024 * 1024; // 100 MB per user

export interface VerifiedFileType {
  mimeType: 'image/jpeg' | 'image/png' | 'image/webp' | 'application/pdf';
  ext: 'jpg' | 'png' | 'webp' | 'pdf';
}

/**
 * Strictly inspects raw binary magic bytes to identify safe receipt file types.
 * Never trusts client-provided extensions or Content-Type headers.
 */
export function detectMagicFileType(buf: Buffer): VerifiedFileType | null {
  if (buf.length < 12) return null;

  // JPEG: FF D8 FF
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return { mimeType: 'image/jpeg', ext: 'jpg' };
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    return { mimeType: 'image/png', ext: 'png' };
  }

  // WebP: RIFF....WEBP
  if (
    buf[0] === 0x52 &&
    buf[1] === 0x49 &&
    buf[2] === 0x46 &&
    buf[3] === 0x46 &&
    buf[8] === 0x57 &&
    buf[9] === 0x45 &&
    buf[10] === 0x42 &&
    buf[11] === 0x50
  ) {
    return { mimeType: 'image/webp', ext: 'webp' };
  }

  // PDF: %PDF-
  if (
    buf[0] === 0x25 &&
    buf[1] === 0x50 &&
    buf[2] === 0x44 &&
    buf[3] === 0x46 &&
    buf[4] === 0x2d
  ) {
    return { mimeType: 'application/pdf', ext: 'pdf' };
  }

  return null;
}

function getUploadsRoot(): string {
  return path.resolve(process.cwd(), 'uploads');
}

export function resolveReceiptDiskPath(storageKey: string): string {
  const root = getUploadsRoot();
  const full = path.resolve(root, storageKey);
  if (!full.startsWith(root + path.sep)) {
    throw new Error('Invalid storage path');
  }
  return full;
}

function sanitizeFilename(name: string): string {
  return name.replace(/[^a-zA-Z0-9._\-\s]/g, '_').trim().slice(0, 140) || 'receipt';
}

export async function listTransactionReceipts(
  db: DB,
  userId: string,
  transactionId: string
): Promise<ReceiptAttachment[]> {
  const rows = await db.query<{
    id: string;
    transaction_id: string;
    original_filename: string;
    mime_type: string;
    size_bytes: number;
    created_at: string;
  }>(
    `SELECT id, transaction_id, original_filename, mime_type, size_bytes, created_at
     FROM receipts
     WHERE user_id = ? AND transaction_id = ?
     ORDER BY created_at DESC`,
    [userId, transactionId]
  );

  return rows.map((r) => ({ ...r, size_bytes: Number(r.size_bytes) }));
}

export async function saveTransactionReceipt(
  db: DB,
  userId: string,
  transactionId: string,
  params: { filename: string; data_base64: string }
): Promise<ReceiptAttachment> {
  const tx = await db.queryOne<{ id: string }>(
    'SELECT id FROM transactions WHERE id = ? AND user_id = ?',
    [transactionId, userId]
  );
  if (!tx) {
    throw new Error('Transaction not found');
  }

  // Strip optional data URI prefix (e.g. "data:image/png;base64,...")
  const base64Clean = params.data_base64.replace(/^data:[^;]+;base64,/i, '').trim();
  const buffer = Buffer.from(base64Clean, 'base64');

  if (buffer.length === 0) {
    throw new Error('Uploaded file is empty');
  }
  if (buffer.length > MAX_RECEIPT_BYTES) {
    throw new Error('Receipt exceeds maximum 5 MB file size');
  }

  const verified = detectMagicFileType(buffer);
  if (!verified) {
    throw new Error(
      'Unsupported file format. Only valid JPEG, PNG, WebP images or PDF files are allowed.'
    );
  }

  const quotaRow = await db.queryOne<{ tx_count: number; total_bytes: number }>(
    `SELECT
       SUM(CASE WHEN transaction_id = ? THEN 1 ELSE 0 END) AS tx_count,
       COALESCE(SUM(size_bytes), 0) AS total_bytes
     FROM receipts
     WHERE user_id = ?`,
    [transactionId, userId]
  );

  if (Number(quotaRow?.tx_count ?? 0) >= MAX_RECEIPTS_PER_TRANSACTION) {
    throw new Error(`Maximum ${MAX_RECEIPTS_PER_TRANSACTION} receipts per transaction reached`);
  }
  if (Number(quotaRow?.total_bytes ?? 0) + buffer.length > MAX_USER_RECEIPT_STORAGE_BYTES) {
    throw new Error('User receipt storage quota (100 MB) exceeded');
  }

  const id = crypto.randomUUID();
  const storageKey = `${userId}/${id}.${verified.ext}`;
  const diskPath = resolveReceiptDiskPath(storageKey);
  fs.mkdirSync(path.dirname(diskPath), { recursive: true });
  fs.writeFileSync(diskPath, buffer);

  const createdAt = new Date().toISOString();
  const cleanName = sanitizeFilename(params.filename);

  try {
    await db.execute(
      `INSERT INTO receipts (id, user_id, transaction_id, storage_key, original_filename, mime_type, size_bytes, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [id, userId, transactionId, storageKey, cleanName, verified.mimeType, buffer.length, createdAt]
    );
  } catch (err) {
    try {
      fs.unlinkSync(diskPath);
    } catch {
      // ignore
    }
    throw err;
  }

  return {
    id,
    transaction_id: transactionId,
    original_filename: cleanName,
    mime_type: verified.mimeType,
    size_bytes: buffer.length,
    created_at: createdAt,
  };
}

export async function getReceiptForDownload(
  db: DB,
  userId: string,
  receiptId: string
): Promise<{
  buffer: Buffer;
  mimeType: string;
  originalFilename: string;
} | null> {
  const row = await db.queryOne<{
    storage_key: string;
    mime_type: string;
    original_filename: string;
  }>(
    'SELECT storage_key, mime_type, original_filename FROM receipts WHERE id = ? AND user_id = ?',
    [receiptId, userId]
  );

  if (!row) return null;
  const diskPath = resolveReceiptDiskPath(row.storage_key);
  if (!fs.existsSync(diskPath)) return null;

  return {
    buffer: fs.readFileSync(diskPath),
    mimeType: row.mime_type,
    originalFilename: row.original_filename,
  };
}

export async function deleteReceiptById(
  db: DB,
  userId: string,
  receiptId: string
): Promise<boolean> {
  const row = await db.queryOne<{ storage_key: string }>(
    'SELECT storage_key FROM receipts WHERE id = ? AND user_id = ?',
    [receiptId, userId]
  );
  if (!row) return false;

  await db.execute('DELETE FROM receipts WHERE id = ? AND user_id = ?', [receiptId, userId]);
  try {
    const diskPath = resolveReceiptDiskPath(row.storage_key);
    if (fs.existsSync(diskPath)) fs.unlinkSync(diskPath);
  } catch {
    // ignore disk errors
  }
  return true;
}

/**
 * Removes physical receipt files for transactions being deleted (called before or alongside DB delete).
 */
export async function deleteReceiptFilesForTransactions(
  db: DB,
  userId: string,
  transactionIds: string[]
): Promise<void> {
  if (transactionIds.length === 0) return;
  const placeholders = transactionIds.map(() => '?').join(', ');
  const rows = await db.query<{ storage_key: string }>(
    `SELECT storage_key FROM receipts WHERE user_id = ? AND transaction_id IN (${placeholders})`,
    [userId, ...transactionIds]
  );

  for (const r of rows) {
    try {
      const diskPath = resolveReceiptDiskPath(r.storage_key);
      if (fs.existsSync(diskPath)) fs.unlinkSync(diskPath);
    } catch {
      // ignore disk errors
    }
  }
}
