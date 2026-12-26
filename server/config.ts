const env = process.env;
const int = (key: string, fallback: number) => {
  const n = Number(env[key]);
  return env[key] && Number.isFinite(n) ? n : fallback;
};
const isProd = env.NODE_ENV === 'production';

if (isProd && !env.JWT_SECRET) throw new Error('JWT_SECRET must be set in production');
if (isProd && !env.DATABASE_URL) throw new Error('DATABASE_URL must be set in production');

export const config = {
  isProd,
  port: int('PORT', 3000),
  databaseUrl: env.DATABASE_URL ?? '',
  redisUrl: env.REDIS_URL ?? '',
  jwtSecret: env.JWT_SECRET || 'dev-only-secret-not-for-production',

  /** The brief needs at least one ball every 3 s; 2.5 s leaves headroom for a slow write. */
  ballIntervalMs: int('BALL_INTERVAL_MS', 2500),
  chatLimit: 5,
  chatWindowMs: 10_000,
  moderationTimeoutMs: int('MODERATION_TIMEOUT_MS', 8000),

  commentaryBatchMs: int('COMMENTARY_BATCH_MS', 12_000),

  seedUsers: [
    { email: env.ADMIN_EMAIL, password: env.ADMIN_PASSWORD, name: 'Match Admin', role: 'admin' as const },
    { email: env.FAN_EMAIL, password: env.FAN_PASSWORD, name: 'Demo Fan', role: 'fan' as const },
  ],
};
