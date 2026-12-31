import 'dotenv/config';
import { getDatabase } from './db/database.js';
import { pruneExpiredSessions } from './services/auth.js';
import { isAtRestEncryptionConfigured } from './services/crypto.js';
import { createApp } from './app.js';

const PORT = Number(process.env.PORT ?? 3001);
const HOST = process.env.HOST?.trim() || undefined;

async function main() {
  if (process.env.NODE_ENV === 'production' && !isAtRestEncryptionConfigured()) {
    console.warn(
      '[Ledger] Security recommendation: set APP_ENCRYPTION_KEY in production to encrypt TOTP 2FA secrets at rest.'
    );
  }

  const db = await getDatabase();
  await pruneExpiredSessions(db);

  const app = createApp(db);

  const onListening = () => {
    const displayHost = HOST ?? 'localhost';
    console.log(`[Ledger] MySQL-backed API server listening on http://${displayHost}:${PORT}`);
  };

  const server = HOST ? app.listen(PORT, HOST, onListening) : app.listen(PORT, onListening);

  // Harden HTTP socket timeouts against slowloris / stalled connections
  server.headersTimeout = 15_000;
  server.requestTimeout = 30_000;
  server.keepAliveTimeout = 65_000;

  let shuttingDown = false;
  const shutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[Ledger] Received ${signal}, shutting down gracefully...`);
    server.close(async () => {
      try {
        await db.close();
      } finally {
        process.exit(0);
      }
    });
    setTimeout(() => process.exit(1), 10_000).unref();
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

main().catch((err) => {
  console.error('[Ledger] Failed to start server. Check your MySQL connection in .env:', err);
  process.exit(1);
});
