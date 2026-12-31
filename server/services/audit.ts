import crypto from 'node:crypto';
import type { Request } from 'express';
import type { DB } from '../db/database.js';
import type { AuditLogEntry } from '../../shared/types.js';

export interface RequestClientMeta {
  ipAddress: string;
  userAgent: string;
  deviceLabel: string;
}

export function parseDeviceLabel(ua: string): string {
  const s = ua || '';
  if (!s) return 'Unknown device';

  let browser = 'Browser';
  if (/Edg\//i.test(s)) browser = 'Edge';
  else if (/Chrome\//i.test(s) && !/Chromium/i.test(s)) browser = 'Chrome';
  else if (/Firefox\//i.test(s)) browser = 'Firefox';
  else if (/Safari\//i.test(s) && !/Chrome/i.test(s)) browser = 'Safari';
  else if (/node|undici|curl|vitest/i.test(s)) browser = 'API Client';

  let os = 'Desktop';
  if (/iPhone|iPad/i.test(s)) os = 'iOS';
  else if (/Android/i.test(s)) os = 'Android';
  else if (/Windows/i.test(s)) os = 'Windows';
  else if (/Mac OS X|Macintosh/i.test(s)) os = 'macOS';
  else if (/Linux/i.test(s)) os = 'Linux';

  return browser === 'API Client' ? 'API Client' : `${browser} on ${os}`;
}

export function extractRequestMeta(req: Request): RequestClientMeta {
  const forwarded = req.headers['x-forwarded-for'];
  const rawIp =
    typeof forwarded === 'string' && forwarded.trim()
      ? forwarded.split(',')[0].trim()
      : req.ip || req.socket.remoteAddress || '127.0.0.1';
  const ipAddress = rawIp.replace(/^::ffff:/, '').slice(0, 64);
  const userAgent = String(req.headers['user-agent'] ?? '').slice(0, 255);
  return {
    ipAddress,
    userAgent,
    deviceLabel: parseDeviceLabel(userAgent),
  };
}

export async function recordAuditLog(
  db: DB,
  params: {
    userId: string;
    eventType: string;
    meta?: Partial<RequestClientMeta>;
    detail?: string;
  }
): Promise<void> {
  try {
    await db.execute(
      `INSERT INTO audit_logs (id, user_id, event_type, ip_address, user_agent, detail, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [
        crypto.randomUUID(),
        params.userId,
        params.eventType,
        (params.meta?.ipAddress ?? '').slice(0, 64),
        (params.meta?.userAgent ?? '').slice(0, 255),
        (params.detail ?? '').slice(0, 255),
        new Date().toISOString(),
      ]
    );
  } catch {
    // Never fail an auth operation solely because audit logging hit a transient error
  }
}

export async function listAuditLogs(
  db: DB,
  userId: string,
  limit = 60
): Promise<AuditLogEntry[]> {
  const safeLimit = Math.min(Math.max(limit, 1), 200);
  return db.query<AuditLogEntry>(
    `SELECT id, event_type, ip_address, user_agent, detail, created_at
     FROM audit_logs
     WHERE user_id = ?
     ORDER BY created_at DESC
     LIMIT ?`,
    [userId, safeLimit]
  );
}
