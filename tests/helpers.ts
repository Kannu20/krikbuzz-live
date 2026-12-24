import type { AddressInfo } from 'node:net';
import { WebSocket } from 'ws';
import type { Llm, LlmRequest } from '../server/ai/llm.ts';
import { createApp } from '../server/app.ts';
import { openDb } from '../server/db.ts';

/** Repeatable randomness, so a failing test fails the same way every time. */
export function seededRng(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
export const noLlm: Llm = { enabled: false, providers: [], json: async () => null };
export const fakeLlm = (reply: (r: LlmRequest) => any): Llm => ({ enabled: true, providers: ['fake'], json: async (r) => reply(r) });
export const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function startApp(llm: Llm = noLlm, seed = 7) {
  process.env.ADMIN_EMAIL ??= '';
  const db = await openDb('');
  const app = await createApp({ db, llm, rng: seededRng(seed), simulate: false });
  await new Promise<void>((r) => app.server.listen(0, r));
  const { port } = app.server.address() as AddressInfo;
  const call = async (method: string, path: string, body?: unknown, token?: string) => {
    const res = await fetch(`http://localhost:${port}${path}`, {
      method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: res.status, body: (await res.json()) as any };
  };
  let n = 0;
  const signup = async (name = `Fan ${++n}`) => {
    const r = await call('POST', '/api/auth/signup', { email: `${name.replace(/\W/g, '')}${Math.random()}@test.dev`, password: 'secret123', name });
    return r.body as { token: string; user: { id: string; role: string } };
  };
  const admin = async () => {
    const u = await signup('Admin');
    await db.query(`UPDATE users SET role = 'admin' WHERE id = $1`, [u.user.id]);
    return u.token;
  };
  /** A WebSocket client that records everything it hears. */
  const connect = async (query: string) => {
    const ws = new WebSocket(`ws://localhost:${port}/ws?${query}`);
    const heard: any[] = [];
    ws.on('message', (m) => heard.push(JSON.parse(m.toString())));
    await new Promise((res, rej) => { ws.once('open', res); ws.once('error', rej); });
    const until = async (ok: () => boolean) => { for (let i = 0; i < 300 && !ok(); i++) await wait(10); if (!ok()) throw new Error('timed out'); };
    await until(() => heard.length > 0 || ws.readyState !== WebSocket.OPEN);
    return { ws, heard, until, balls: () => heard.filter((m) => m.type === 'ball') };
  };
  return { ...app, db, call, signup, admin, connect, port };
}
