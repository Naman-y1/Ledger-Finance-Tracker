import { Router, type Request, type Response } from 'express';
import type { DB } from '../db/database.js';
import {
  changePasswordSchema,
  loginSchema,
  passwordConfirmSchema,
  resetPasswordSchema,
  signupSchema,
} from '../../shared/schemas.js';
import {
  AuthError,
  changeUserPassword,
  clearSessionCookie,
  deleteSession,
  deleteUserAccount,
  loginUser,
  lookupSession,
  regenerateRecoveryCodes,
  resetPasswordWithRecoveryCode,
  setSessionCookie,
  signupUser,
} from '../services/auth.js';
import {
  getAuthUserId,
  readSessionTokenFromRequest,
  requireAuth,
} from '../middleware/auth.js';
import {
  createAuthRateLimitMiddleware,
  type AuthRateLimitConfig,
  type SlidingWindowLimiter,
} from '../middleware/rateLimit.js';

export function createAuthRouter(
  db: DB,
  limiter: SlidingWindowLimiter,
  rateLimits: AuthRateLimitConfig
): Router {
  const router = Router();

  const signupLimit = createAuthRateLimitMiddleware(limiter, 'signup', rateLimits.signup, false);
  const loginLimit = createAuthRateLimitMiddleware(limiter, 'login', rateLimits.login, true);
  const resetLimit = createAuthRateLimitMiddleware(
    limiter,
    'resetPassword',
    rateLimits.resetPassword,
    true
  );

  router.get('/me', async (req, res) => {
    const token = readSessionTokenFromRequest(req);
    if (!token) {
      res.status(401).json({ error: 'Not authenticated' });
      return;
    }
    const user = await lookupSession(db, token);
    if (!user) {
      clearSessionCookie(req, res);
      res.status(401).json({ error: 'Session expired or invalid' });
      return;
    }
    res.json({ user });
  });

  router.post('/signup', signupLimit, async (req, res) => {
    const parsed = signupSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message ?? 'Invalid signup details',
        fieldErrors: parsed.error.flatten().fieldErrors,
      });
      return;
    }

    try {
      const result = await signupUser(db, parsed.data);
      setSessionCookie(req, res, result.token);
      res.status(201).json({
        user: result.user,
        recoveryCodes: result.recoveryCodes,
      });
    } catch (err) {
      if (err instanceof AuthError) {
        res.status(err.status).json({ error: err.message });
        return;
      }
      throw err;
    }
  });

  router.post('/login', loginLimit, async (req, res) => {
    const parsed = loginSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message ?? 'Invalid login credentials',
        fieldErrors: parsed.error.flatten().fieldErrors,
      });
      return;
    }

    try {
      const result = await loginUser(db, parsed.data);
      setSessionCookie(req, res, result.token);
      res.json({ user: result.user });
    } catch (err) {
      if (err instanceof AuthError) {
        res.status(err.status).json({ error: err.message });
        return;
      }
      throw err;
    }
  });

  router.post('/logout', async (req, res) => {
    const token = readSessionTokenFromRequest(req);
    if (token) {
      await deleteSession(db, token);
    }
    clearSessionCookie(req, res);
    res.json({ loggedOut: true });
  });

  router.post('/reset-password', resetLimit, async (req, res) => {
    const parsed = resetPasswordSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message ?? 'Invalid reset request',
        fieldErrors: parsed.error.flatten().fieldErrors,
      });
      return;
    }

    try {
      const result = await resetPasswordWithRecoveryCode(db, parsed.data);
      setSessionCookie(req, res, result.token);
      res.json({
        user: result.user,
        remaining_recovery_codes: result.user.remaining_recovery_codes,
      });
    } catch (err) {
      if (err instanceof AuthError) {
        res.status(err.status).json({ error: err.message });
        return;
      }
      throw err;
    }
  });

  router.post('/change-password', requireAuth(db), async (req, res) => {
    const parsed = changePasswordSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message ?? 'Invalid password change request',
        fieldErrors: parsed.error.flatten().fieldErrors,
      });
      return;
    }

    try {
      const userId = getAuthUserId(req);
      const result = await changeUserPassword(db, userId, parsed.data);
      setSessionCookie(req, res, result.token);
      res.json({ user: result.user });
    } catch (err) {
      if (err instanceof AuthError) {
        res.status(err.status).json({ error: err.message });
        return;
      }
      throw err;
    }
  });

  router.post('/recovery-codes/regenerate', requireAuth(db), async (req, res) => {
    const parsed = passwordConfirmSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message ?? 'Password confirmation is required',
      });
      return;
    }

    try {
      const userId = getAuthUserId(req);
      const result = await regenerateRecoveryCodes(db, userId, parsed.data.password);
      res.json(result);
    } catch (err) {
      if (err instanceof AuthError) {
        res.status(err.status).json({ error: err.message });
        return;
      }
      throw err;
    }
  });

  const handleDeleteAccount = async (req: Request, res: Response) => {
    const parsed = passwordConfirmSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message ?? 'Password confirmation is required',
      });
      return;
    }

    try {
      const userId = getAuthUserId(req);
      await deleteUserAccount(db, userId, parsed.data.password);
      clearSessionCookie(req, res);
      res.json({ deleted: true });
    } catch (err) {
      if (err instanceof AuthError) {
        res.status(err.status).json({ error: err.message });
        return;
      }
      throw err;
    }
  };

  router.delete('/account', requireAuth(db), handleDeleteAccount);
  router.post('/delete-account', requireAuth(db), handleDeleteAccount);

  return router;
}
