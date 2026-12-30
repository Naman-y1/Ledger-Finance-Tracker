import type { NextFunction, Request, Response } from 'express';
import type { DB } from '../db/database.js';
import type { AuthUser } from '../../shared/types.js';
import {
  SESSION_COOKIE_NAME,
  clearSessionCookie,
  lookupSession,
  parseCookies,
} from '../services/auth.js';

declare global {
  namespace Express {
    interface Request {
      authUser?: AuthUser;
      sessionToken?: string;
    }
  }
}

export function readSessionTokenFromRequest(req: Request): string | null {
  const cookies = parseCookies(req.headers.cookie);
  return cookies[SESSION_COOKIE_NAME] || null;
}

/**
 * Enforces an authenticated MySQL-backed session.
 * Never trusts any user_id sent in request headers, body, query, or params.
 */
export function requireAuth(db: DB) {
  return async (req: Request, res: Response, next: NextFunction) => {
    const token = readSessionTokenFromRequest(req);
    if (!token) {
      res.status(401).json({ error: 'Authentication required' });
      return;
    }

    const user = await lookupSession(db, token);
    if (!user) {
      clearSessionCookie(req, res);
      res.status(401).json({ error: 'Session expired or invalid. Please sign in again.' });
      return;
    }

    req.authUser = user;
    req.sessionToken = token;
    next();
  };
}

/**
 * Returns the authenticated user ID strictly from the verified session.
 */
export function getAuthUserId(req: Request): string {
  if (!req.authUser?.id) {
    throw new Error('Missing authenticated user on protected route');
  }
  return req.authUser.id;
}
