import type { Ball, MatchState, Team } from '../../shared/cricket.ts';

export interface User { id: string; name: string; email: string; role: 'fan' | 'admin' }
export interface MatchInfo { id: string; title: string; venue: string; mode: 'auto' | 'manual'; teams: Team[]; state: MatchState }
export interface ChatMessage { id: number; userId: string; name: string; text: string; at: string }
export interface Summary { innings: number; batting: string; headline: string; highlights: string[]; source: 'ai' | 'template' }
export interface Snapshot { match: MatchInfo; balls: Ball[]; chat: ChatMessage[]; summaries: Summary[] }
export interface Prediction { game: number; innings: number; over: number; bucket: string; status: 'open' | 'scored' | 'void'; points: number; runs: number | null }
export interface Leader { rank: number; userId: string; name: string; points: number; predictions: number; exact: number }

/** localStorage throws in some private modes, so every access is guarded. */
export const store = {
  get<T>(key: string): T | null { try { return JSON.parse(localStorage.getItem(`kb:${key}`) ?? 'null'); } catch { return null; } },
  set(key: string, value: unknown) { try { localStorage.setItem(`kb:${key}`, JSON.stringify(value)); } catch { /* storage full or blocked */ } },
  remove(key: string) { try { localStorage.removeItem(`kb:${key}`); } catch { /* blocked */ } },
};

export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string) { super(message); }
}

export async function api<T>(path: string, options: { method?: string; body?: unknown } = {}): Promise<T> {
  const token = store.get<string>('token');
  let res: Response;
  try {
    res = await fetch(`/api${path}`, {
      method: options.method ?? 'GET',
      headers: { ...(options.body ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) },
      ...(options.body ? { body: JSON.stringify(options.body) } : {}),
    });
  } catch {
    throw new ApiError(0, 'offline', "Can't reach the server. Check your connection and try again.");
  }
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && token && data.error === 'invalid_token') { store.remove('token'); window.dispatchEvent(new Event('kb:logout')); }
  if (!res.ok) throw new ApiError(res.status, data.error ?? 'error', data.message ?? 'Something went wrong. Try again.');
  return data as T;
}
export const errorText = (e: unknown) => (e instanceof Error ? e.message : 'Something went wrong. Try again.');
