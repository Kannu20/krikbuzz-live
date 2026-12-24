import { randomUUID } from 'node:crypto';
import { config } from './config.ts';
import type { Db } from './db.ts';
import type { Matches } from './matches.ts';

const LEASE_MS = 5000;

/**
 * Keeps the demo match live forever.
 * With several instances, exactly one holds the lease and bowls. If it dies, the lease
 * expires and another takes over in under 8 seconds. Nothing is lost: the score is in Postgres.
 */
export function startRunner(db: Db, matches: Matches, matchId = 'demo') {
  const owner = randomUUID();
  let stopped = false;
  let timer: NodeJS.Timeout;
  let running: Promise<void> = Promise.resolve();

  async function holdLease(): Promise<boolean> {
    const rows = await db.query(
      `INSERT INTO leases (name, owner, expires_at) VALUES ($1, $2, now() + $3 * interval '1 millisecond')
       ON CONFLICT (name) DO UPDATE SET owner = EXCLUDED.owner, expires_at = EXCLUDED.expires_at
       WHERE leases.owner = EXCLUDED.owner OR leases.expires_at < now() RETURNING owner`,
      [`simulator:${matchId}`, owner, LEASE_MS]);
    return rows.length === 1;
  }

  async function tick() {
    const started = Date.now();
    try {
      if (await holdLease()) await matches.bowl(matchId);
    } catch (e) {
      // Nothing was committed, so the next tick simply tries this ball again.
      console.error('[runner]', (e as Error).message);
    }
    // Subtract the time spent, so slow writes do not stretch the gap between balls.
    if (!stopped) timer = setTimeout(run, Math.max(50, config.ballIntervalMs - (Date.now() - started)));
  }
  const run = () => { running = tick(); };
  run();

  return {
    async stop() {
      stopped = true;
      clearTimeout(timer);
      await running;
      // Hand over at once instead of making fans wait for the lease to expire.
      await db.query('DELETE FROM leases WHERE name = $1 AND owner = $2', [`simulator:${matchId}`, owner]).catch(() => {});
    },
  };
}
