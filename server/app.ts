import express, { type Request, type Response, type NextFunction } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import type { DB } from './db/database.js';
import { requireAuth } from './middleware/auth.js';
import {
  createAuthRateLimitMiddleware,
  DEFAULT_AUTH_RATE_LIMITS,
  SlidingWindowLimiter,
  type AuthRateLimitConfig,
} from './middleware/rateLimit.js';
import { createAuthRouter } from './routes/auth.js';
import { createAccountsRouter } from './routes/accounts.js';
import { createCategoriesRouter } from './routes/categories.js';
import { createTransactionsRouter } from './routes/transactions.js';
import { createBudgetsRouter } from './routes/budgets.js';
import { createDashboardRouter } from './routes/dashboard.js';
import { createReportsRouter } from './routes/reports.js';
import { createImportsRouter } from './routes/imports.js';
import { createSettingsRouter } from './routes/settings.js';
import { createRecurringRouter } from './routes/recurring.js';
import { createGoalsRouter } from './routes/goals.js';
import { createFxRouter } from './routes/fx.js';
import { createReceiptsRouter } from './routes/receipts.js';
import { createRulesRouter } from './routes/rules.js';
import { AppError } from './services/errors.js';

export interface CreateAppOptions {
  rateLimits?: Partial<AuthRateLimitConfig>;
  trustProxy?: boolean | number | string;
  allowedOrigins?: string[];
}

function resolveTrustProxy(override?: boolean | number | string): boolean | number | string {
  if (override !== undefined) return override;
  const raw = process.env.TRUST_PROXY?.trim();
  if (!raw || raw === 'false' || raw === '0') return false;
  if (raw === 'true') return true;
  if (/^\d+$/.test(raw)) return Number(raw);
  return raw;
}

function parseConfiguredOrigins(override?: string[]): Set<string> {
  const result = new Set<string>();
  const list =
    override ??
    (process.env.ALLOWED_ORIGINS ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);

  for (const item of list) {
    try {
      result.add(new URL(item).origin);
    } catch {
      // Ignore malformed entries
    }
  }
  return result;
}

function isLoopbackHost(hostHeader: string): boolean {
  const lower = hostHeader.toLowerCase();
  return (
    lower.startsWith('localhost') ||
    lower.startsWith('127.0.0.1') ||
    lower.startsWith('[::1]')
  );
}

const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' https://fonts.gstatic.com data:",
  "img-src 'self' data: blob:",
  "connect-src 'self'",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "object-src 'none'",
].join('; ');

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const BLOCKED_FORM_CONTENT_TYPES = [
  'application/x-www-form-urlencoded',
  'multipart/form-data',
  'text/plain',
];

export function createApp(db: DB, options: CreateAppOptions = {}) {
  const app = express();

  app.disable('x-powered-by');

  const trustProxy = resolveTrustProxy(options.trustProxy);
  if (trustProxy !== false) {
    app.set('trust proxy', trustProxy);
  }

  // Global defensive security headers
  app.use((req: Request, res: Response, next: NextFunction) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    res.setHeader('Content-Security-Policy', CONTENT_SECURITY_POLICY);

    if (req.secure || process.env.COOKIE_SECURE === 'true') {
      res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }
    next();
  });

  // Scoped JSON body size limits: 16 MB strictly for statement/receipt uploads, 1 MB everywhere else
  const smallJsonParser = express.json({ limit: '1mb' });
  const uploadJsonParser = express.json({ limit: '16mb' });
  app.use((req: Request, res: Response, next: NextFunction) => {
    if (req.path.startsWith('/api/imports') || req.path.startsWith('/api/receipts')) {
      uploadJsonParser(req, res, next);
      return;
    }
    smallJsonParser(req, res, next);
  });

  // Prevent browser or proxy caching of private user API responses
  app.use('/api', (_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store, private');
    next();
  });

  // Defense-in-depth CSRF Origin / Referer / Sec-Fetch-Site & Content-Type guard on API mutations
  const configuredOrigins = parseConfiguredOrigins(options.allowedOrigins);
  app.use('/api', (req: Request, res: Response, next: NextFunction) => {
    if (!MUTATING_METHODS.has(req.method)) {
      next();
      return;
    }

    const contentType = String(req.headers['content-type'] ?? '')
      .split(';')[0]
      .trim()
      .toLowerCase();
    if (contentType && BLOCKED_FORM_CONTENT_TYPES.includes(contentType)) {
      res.status(415).json({ error: 'Unsupported Content-Type. Use application/json.' });
      return;
    }

    const fetchSite = String(req.headers['sec-fetch-site'] ?? '').toLowerCase();
    if (fetchSite === 'cross-site') {
      res.status(403).json({ error: 'Cross-site request blocked' });
      return;
    }

    const rawOrigin =
      typeof req.headers.origin === 'string' && req.headers.origin.trim()
        ? req.headers.origin.trim()
        : typeof req.headers.referer === 'string' && req.headers.referer.trim()
          ? req.headers.referer.trim()
          : '';

    if (rawOrigin) {
      let parsedOrigin: string;
      try {
        parsedOrigin = new URL(rawOrigin).origin;
      } catch {
        res.status(403).json({ error: 'Invalid request origin' });
        return;
      }

      if (parsedOrigin === 'null') {
        res.status(403).json({ error: 'Cross-origin request blocked' });
        return;
      }

      const allowed = new Set<string>(configuredOrigins);
      const host = req.get('host');
      if (host) {
        allowed.add(`http://${host}`);
        allowed.add(`https://${host}`);
        if (process.env.NODE_ENV !== 'production' && isLoopbackHost(host)) {
          allowed.add('http://localhost:5173');
          allowed.add('http://127.0.0.1:5173');
        }
      }

      if (!allowed.has(parsedOrigin)) {
        res.status(403).json({ error: 'Cross-origin request blocked' });
        return;
      }
    }

    next();
  });

  app.get('/api/health', async (_req, res) => {
    try {
      await db.queryOne('SELECT 1 AS ok');
      res.json({ status: 'ok', database: 'connected' });
    } catch {
      res.status(503).json({ status: 'error', database: 'disconnected' });
    }
  });

  const limiter = new SlidingWindowLimiter();
  const rateLimits: AuthRateLimitConfig = {
    signup: options.rateLimits?.signup ?? DEFAULT_AUTH_RATE_LIMITS.signup,
    login: options.rateLimits?.login ?? DEFAULT_AUTH_RATE_LIMITS.login,
    resetPassword: options.rateLimits?.resetPassword ?? DEFAULT_AUTH_RATE_LIMITS.resetPassword,
    twofaVerify: options.rateLimits?.twofaVerify ?? DEFAULT_AUTH_RATE_LIMITS.twofaVerify,
    sensitiveAuth: options.rateLimits?.sensitiveAuth ?? DEFAULT_AUTH_RATE_LIMITS.sensitiveAuth,
    heavyOperation: options.rateLimits?.heavyOperation ?? DEFAULT_AUTH_RATE_LIMITS.heavyOperation,
  };

  const heavyLimit = createAuthRateLimitMiddleware(
    limiter,
    'heavyOperation',
    rateLimits.heavyOperation,
    { includeUserIdKey: true }
  );

  app.use('/api/auth', createAuthRouter(db, limiter, rateLimits));

  const authGuard = requireAuth(db);
  app.use('/api/accounts', authGuard, createAccountsRouter(db));
  app.use('/api/categories', authGuard, createCategoriesRouter(db));
  app.use('/api/transactions', authGuard, createTransactionsRouter(db));
  app.use('/api/budgets', authGuard, createBudgetsRouter(db));
  app.use('/api/dashboard', authGuard, createDashboardRouter(db));
  app.use('/api/reports', authGuard, createReportsRouter(db));
  app.use('/api/imports', authGuard, createImportsRouter(db, heavyLimit));
  app.use('/api/settings', authGuard, createSettingsRouter(db, heavyLimit));
  app.use('/api/recurring', authGuard, createRecurringRouter(db));
  app.use('/api/goals', authGuard, createGoalsRouter(db));
  app.use('/api/fx', authGuard, createFxRouter(db));
  app.use('/api/receipts', authGuard, createReceiptsRouter(db, heavyLimit));
  app.use('/api/rules', authGuard, createRulesRouter(db));

  // Serve built Vite client assets in production if dist/client exists
  const clientDist = path.resolve(process.cwd(), 'dist', 'client');
  if (fs.existsSync(clientDist)) {
    app.use(express.static(clientDist));
    app.get(/^(?!\/api).*/, (_req, res) => {
      res.sendFile(path.join(clientDist, 'index.html'));
    });
  }

  // Unified safe JSON error handler — never leaks internal stack/SQL/FS errors
  app.use(
    (
      err: unknown,
      _req: express.Request,
      res: express.Response,
      _next: express.NextFunction
    ) => {
      if (err instanceof AppError) {
        res.status(err.status).json({ error: err.message });
        return;
      }

      if (typeof err === 'object' && err !== null) {
        const status =
          'status' in err && typeof (err as { status: unknown }).status === 'number'
            ? (err as { status: number }).status
            : 'statusCode' in err && typeof (err as { statusCode: unknown }).statusCode === 'number'
              ? (err as { statusCode: number }).statusCode
              : 500;
        const errType = 'type' in err ? String((err as { type: unknown }).type) : '';

        if (status === 413 || errType === 'entity.too.large') {
          res.status(413).json({ error: 'Request payload is too large' });
          return;
        }
        if (status === 400 && errType === 'entity.parse.failed') {
          res.status(400).json({ error: 'Invalid JSON request body' });
          return;
        }
      }

      console.error('[API Error]', err);
      res.status(500).json({ error: 'Internal server error' });
    }
  );

  return app;
}
