import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import type { DB } from './db/database.js';
import { requireAuth } from './middleware/auth.js';
import {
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

export interface CreateAppOptions {
  rateLimits?: Partial<AuthRateLimitConfig>;
}

export function createApp(db: DB, options: CreateAppOptions = {}) {
  const app = express();

  app.use(express.json({ limit: '10mb' }));

  // Prevent browser or proxy caching of private user API responses
  app.use('/api', (_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store, private');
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
  };

  app.use('/api/auth', createAuthRouter(db, limiter, rateLimits));

  const authGuard = requireAuth(db);
  app.use('/api/accounts', authGuard, createAccountsRouter(db));
  app.use('/api/categories', authGuard, createCategoriesRouter(db));
  app.use('/api/transactions', authGuard, createTransactionsRouter(db));
  app.use('/api/budgets', authGuard, createBudgetsRouter(db));
  app.use('/api/dashboard', authGuard, createDashboardRouter(db));
  app.use('/api/reports', authGuard, createReportsRouter(db));
  app.use('/api/imports', authGuard, createImportsRouter(db));
  app.use('/api/settings', authGuard, createSettingsRouter(db));
  app.use('/api/recurring', authGuard, createRecurringRouter(db));
  app.use('/api/goals', authGuard, createGoalsRouter(db));
  app.use('/api/fx', authGuard, createFxRouter(db));
  app.use('/api/receipts', authGuard, createReceiptsRouter(db));
  app.use('/api/rules', authGuard, createRulesRouter(db));

  // Serve built Vite client assets in production if dist/client exists
  const clientDist = path.resolve(process.cwd(), 'dist', 'client');
  if (fs.existsSync(clientDist)) {
    app.use(express.static(clientDist));
    app.get(/^(?!\/api).*/, (_req, res) => {
      res.sendFile(path.join(clientDist, 'index.html'));
    });
  }

  // Unified JSON error handler
  app.use(
    (
      err: unknown,
      _req: express.Request,
      res: express.Response,
      _next: express.NextFunction
    ) => {
      console.error('[API Error]', err);
      const message = err instanceof Error ? err.message : 'Internal server error';
      res.status(500).json({ error: message });
    }
  );

  return app;
}
