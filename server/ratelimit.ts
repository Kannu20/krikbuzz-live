import type { Redis } from 'ioredis';

/** Sliding window: at most `limit` hits in any `windowMs`. Returns 0 if allowed, else ms until the next free slot. */
export interface RateLimiter { hit(key: string, limit: number, windowMs: number): Promise<number> }

export function memoryLimiter(now: () => number = Date.now): RateLimiter {
  const hits = new Map<string, number[]>();
  return {
    async hit(key, limit, windowMs) {
      const t = now();
      if (hits.size > 10_000) for (const [k, v] of hits) if (v[v.length - 1]! < t - 3_600_000) hits.delete(k);
      const recent = (hits.get(key) ?? []).filter((x) => x > t - windowMs);
      const allowed = recent.length < limit;
      if (allowed) recent.push(t);
      hits.set(key, recent);
      return allowed ? 0 : recent[0]! + windowMs - t;
    },
  };
}

// Runs atomically inside Redis, so two instances cannot both let the 5th message through.
const LUA = `
local now, window, limit = tonumber(ARGV[1]), tonumber(ARGV[2]), tonumber(ARGV[3])
redis.call('ZREMRANGEBYSCORE', KEYS[1], 0, now - window)
if redis.call('ZCARD', KEYS[1]) < limit then
  redis.call('ZADD', KEYS[1], now, ARGV[4])
  redis.call('PEXPIRE', KEYS[1], window)
  return 0
end
return tonumber(redis.call('ZRANGE', KEYS[1], 0, 0, 'WITHSCORES')[2]) + window - now`;

export function createLimiter(redis: Redis | null): RateLimiter {
  const memory = memoryLimiter();
  if (!redis) return memory;
  return {
    async hit(key, limit, windowMs) {
      try {
        const now = Date.now();
        return Number(await redis.eval(LUA, 1, `rl:${key}`, now, windowMs, limit, `${now}-${Math.random()}`));
      } catch {
        return memory.hit(key, limit, windowMs); // Redis down: limit per instance instead of not at all
      }
    },
  };
}
