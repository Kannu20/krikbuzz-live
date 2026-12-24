import { Redis } from 'ioredis';

export type Message = { type: string; matchId: string } & Record<string, any>;
export interface Bus {
  publish(msg: Message): void;
  subscribe(fn: (msg: Message) => void): void;
  redis: Redis | null;
  close(): Promise<void>;
}

const CHANNEL = 'krikbuzz:events';

/**
 * How an event reaches every WebSocket hub.
 * One instance: a plain function call. Several instances: Redis pub/sub.
 * Redis pub/sub can drop messages, which is safe here: the hub notices a jump in
 * seq and reads the missing balls from Postgres.
 */
export function createBus(redisUrl: string): Bus {
  const listeners: ((m: Message) => void)[] = [];
  const deliver = (m: Message) => listeners.forEach((fn) => fn(m));
  if (!redisUrl) {
    return { publish: deliver, subscribe: (fn) => void listeners.push(fn), redis: null, close: async () => {} };
  }

  const pub = new Redis(redisUrl, { maxRetriesPerRequest: 1, enableOfflineQueue: false });
  const sub = new Redis(redisUrl, { maxRetriesPerRequest: null });
  for (const [name, r] of [['pub', pub], ['sub', sub]] as const) r.on('error', (e) => console.error(`[redis ${name}]`, e.message));
  sub.subscribe(CHANNEL).catch((e) => console.error('[redis] subscribe failed:', e.message));
  sub.on('message', (_channel, raw) => deliver(JSON.parse(raw)));
  return {
    // If Redis is down, fans on this instance still get their ball.
    publish: (m) => void pub.publish(CHANNEL, JSON.stringify(m)).catch(() => deliver(m)),
    subscribe: (fn) => void listeners.push(fn),
    redis: pub,
    close: async () => { pub.disconnect(); sub.disconnect(); },
  };
}
