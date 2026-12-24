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
  /** Finished demo games kept for replay. The loop makes ~34,000 balls a day, so old ones are pruned. */
  keepGames: int('DEMO_KEEP_GAMES', 2),
  /** How many overs ahead a fan may predict. 2 tolerates an over ending while the request is in flight. */
  predictionLookahead: int('PREDICTION_LOOKAHEAD', 2),

  chatLimit: 5,
  chatWindowMs: 10_000,
  moderationTimeoutMs: int('MODERATION_TIMEOUT_MS', 1500),

  commentaryBatchMs: int('COMMENTARY_BATCH_MS', 12_000),
  commentaryDailyCalls: int('COMMENTARY_DAILY_CALLS', 350),

  seedUsers: [
    { email: env.ADMIN_EMAIL, password: env.ADMIN_PASSWORD, name: 'Match Admin', role: 'admin' as const },
    { email: env.FAN_EMAIL, password: env.FAN_PASSWORD, name: 'Demo Fan', role: 'fan' as const },
  ],
};
