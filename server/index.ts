import 'dotenv/config';
import { getDatabase } from './db/database.js';
import { pruneExpiredSessions } from './services/auth.js';
import { createApp } from './app.js';

const PORT = Number(process.env.PORT ?? 3001);

async function main() {
  const db = await getDatabase();
  await pruneExpiredSessions(db);

  const app = createApp(db);

  app.listen(PORT, () => {
    console.log(`[Ledger] MySQL-backed API server listening on http://localhost:${PORT}`);
  });
}

main().catch((err) => {
  console.error('[Ledger] Failed to start server. Check your MySQL connection in .env:', err);
  process.exit(1);
});
