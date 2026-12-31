import type { Response } from 'express';

/**
 * Safe domain error whose HTTP status and message are explicitly intended
 * for API clients. Unexpected errors (DB/SQL/FS/library exceptions) are masked
 * by `sendRouteError` and the global error handler with a generic 500 message.
 */
export class AppError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = 'AppError';
    this.status = status;
  }
}

export function isInternalSystemError(err: unknown): boolean {
  if (typeof err !== 'object' || err === null) return false;
  if ('sqlState' in err || 'sqlMessage' in err || 'sql' in err) return true;
  if ('errno' in err && typeof (err as { errno: unknown }).errno === 'number') return true;
  if ('code' in err && typeof (err as { code: unknown }).code === 'string') {
    const code = (err as { code: string }).code;
    if (/^(ER_|PROTOCOL_|ECONN|ETIMEDOUT|ENOTFOUND|EACCES|ENOENT|EPERM|EISDIR|ENOSPC|ERR_)/.test(code)) {
      return true;
    }
  }
  return false;
}

/**
 * Safely sends a client error for known domain exceptions while hiding raw
 * MySQL, filesystem, or runtime exception messages behind a generic 500 response.
 */
export function sendRouteError(
  res: Response,
  err: unknown,
  fallbackMessage: string,
  defaultStatus = 400
): void {
  if (err instanceof AppError) {
    res.status(err.status).json({ error: err.message });
    return;
  }
  if (isInternalSystemError(err)) {
    console.error('[API Internal Error]', err);
    res.status(500).json({ error: 'Internal server error' });
    return;
  }
  if (err instanceof Error) {
    const msg = err.message || fallbackMessage;
    const status = msg.toLowerCase().includes('not found') ? 404 : defaultStatus;
    res.status(status).json({ error: msg });
    return;
  }
  res.status(defaultStatus).json({ error: fallbackMessage });
}
