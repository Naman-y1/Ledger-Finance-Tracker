import { Router, type Request, type Response } from 'express';
import type { DB } from '../db/database.js';
import {
  addEmailSchema,
  changePasswordSchema,
  loginSchema,
  passwordConfirmSchema,
  resetPasswordSchema,
  signupSchema,
  totpDisableSchema,
  totpVerifySchema,
  verify2faLoginSchema,
} from '../../shared/schemas.js';
import {
  addUserEmail,
  AuthError,
  changeUserPassword,
  clearSessionCookie,
  confirmTotpSetup,
  deleteSession,
  deleteUserAccount,
  disableTotp,
  listUserSessions,
  loginUser,
  lookupSession,
  regenerateRecoveryCodes,
  resetPasswordWithRecoveryCode,
  revokeUserSessionById,
  setSessionCookie,
  signupUser,
  startTotpSetup,
  verifyTwoFactorLogin,
} from '../services/auth.js';
import { extractRequestMeta, listAuditLogs, recordAuditLog } from '../services/audit.js';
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
  const twofaLimit = createAuthRateLimitMiddleware(limiter, 'twofaVerify', rateLimits.twofaVerify, {
    includeChallengeKey: true,
  });
  const resetLimit = createAuthRateLimitMiddleware(
    limiter,
    'resetPassword',
    rateLimits.resetPassword,
    true
  );
  const sensitiveAuthLimit = createAuthRateLimitMiddleware(
    limiter,
    'sensitiveAuth',
    rateLimits.sensitiveAuth,
    { includeUserIdKey: true }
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
      const result = await signupUser(db, parsed.data, extractRequestMeta(req));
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
      const result = await loginUser(db, parsed.data, extractRequestMeta(req));
      if (result.requires2fa) {
        res.json({
          requires_2fa: true,
          challenge_token: result.challengeToken,
        });
        return;
      }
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

  router.post('/login/2fa', twofaLimit, async (req, res) => {
    const parsed = verify2faLoginSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message ?? 'Invalid 2FA verification payload',
      });
      return;
    }

    try {
      const result = await verifyTwoFactorLogin(db, parsed.data, extractRequestMeta(req));
      setSessionCookie(req, res, result.token);
      res.json({ user: result.user, used_recovery_code: result.usedRecoveryCode });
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
      const userId = await deleteSession(db, token);
      if (userId) {
        await recordAuditLog(db, {
          userId,
          eventType: 'logout',
          meta: extractRequestMeta(req),
          detail: 'Signed out',
        });
      }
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
      const result = await resetPasswordWithRecoveryCode(db, parsed.data, extractRequestMeta(req));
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

  router.post('/change-password', requireAuth(db), sensitiveAuthLimit, async (req, res) => {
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
      const result = await changeUserPassword(db, userId, parsed.data, extractRequestMeta(req));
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

  router.post('/email', requireAuth(db), sensitiveAuthLimit, async (req, res) => {
    const parsed = addEmailSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message ?? 'Enter a valid email address',
        fieldErrors: parsed.error.flatten().fieldErrors,
      });
      return;
    }

    try {
      const userId = getAuthUserId(req);
      const user = await addUserEmail(db, userId, parsed.data.email, extractRequestMeta(req));
      res.json({ user });
    } catch (err) {
      if (err instanceof AuthError) {
        res.status(err.status).json({ error: err.message });
        return;
      }
      throw err;
    }
  });

  router.post('/recovery-codes/regenerate', requireAuth(db), sensitiveAuthLimit, async (req, res) => {
    const parsed = passwordConfirmSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message ?? 'Password confirmation is required',
      });
      return;
    }

    try {
      const userId = getAuthUserId(req);
      const result = await regenerateRecoveryCodes(
        db,
        userId,
        parsed.data.password,
        extractRequestMeta(req)
      );
      res.json(result);
    } catch (err) {
      if (err instanceof AuthError) {
        res.status(err.status).json({ error: err.message });
        return;
      }
      throw err;
    }
  });

  // Active Sessions Manager
  router.get('/sessions', requireAuth(db), async (req, res) => {
    const userId = getAuthUserId(req);
    const items = await listUserSessions(db, userId, req.sessionToken);
    res.json({ items });
  });

  router.delete('/sessions/:id', requireAuth(db), async (req, res) => {
    const userId = getAuthUserId(req);
    const sessionId = String(req.params.id);
    const revoked = await revokeUserSessionById(db, userId, sessionId, extractRequestMeta(req));
    if (!revoked) {
      res.status(404).json({ error: 'Session not found' });
      return;
    }
    res.json({ revoked: true });
  });

  // Optional TOTP 2FA setup / verify / disable
  router.post('/2fa/setup', requireAuth(db), sensitiveAuthLimit, async (req, res) => {
    const userId = getAuthUserId(req);
    const setup = await startTotpSetup(db, userId);
    res.json(setup);
  });

  router.post('/2fa/verify', requireAuth(db), sensitiveAuthLimit, async (req, res) => {
    const parsed = totpVerifySchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid 6-digit code' });
      return;
    }
    try {
      const userId = getAuthUserId(req);
      const result = await confirmTotpSetup(db, userId, parsed.data.code, extractRequestMeta(req));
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

  router.post('/2fa/disable', requireAuth(db), sensitiveAuthLimit, async (req, res) => {
    const parsed = totpDisableSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid 2FA disable data' });
      return;
    }
    try {
      const userId = getAuthUserId(req);
      const result = await disableTotp(db, userId, parsed.data, extractRequestMeta(req));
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

  // Read-only In-App Security Audit Log
  router.get('/audit-logs', requireAuth(db), async (req, res) => {
    const userId = getAuthUserId(req);
    const limit = req.query.limit ? Number(req.query.limit) : 60;
    const items = await listAuditLogs(db, userId, limit);
    res.json({ items });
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

  router.delete('/account', requireAuth(db), sensitiveAuthLimit, handleDeleteAccount);
  router.post('/delete-account', requireAuth(db), sensitiveAuthLimit, handleDeleteAccount);

  return router;
}
