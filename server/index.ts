import path from 'node:path';
import { createLlm } from './ai/llm.ts';
import { createApp } from './app.ts';
import { config } from './config.ts';
import { openDb } from './db.ts';

const db = await openDb(config.databaseUrl, '.data/pglite');
const llm = createLlm();
const app = await createApp({ db, llm, redisUrl: config.redisUrl, webDir: path.resolve('dist/web') });

app.server.listen(config.port, () => {
  console.log(`Krikbuzz Live on http://localhost:${config.port}`);
  console.log(`  database: ${config.databaseUrl ? 'Postgres' : 'PGlite (.data/pglite)'} | fan-out: ${config.redisUrl ? 'Redis' : 'single instance'}`);
  console.log(`  AI: ${llm.enabled ? llm.providers.join(', then ') : 'no key set, using built-in lines and keyword routing'}`);
});

let closing = false;
for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.on(signal, async () => {
    if (closing) return;
    closing = true;
    setTimeout(() => process.exit(1), 8000).unref();
    await app.close();
    process.exit(0);
  });
}
