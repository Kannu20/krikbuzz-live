import { useCallback, useEffect, useReducer } from 'react';
import { type Ball, applyBall } from '../../shared/cricket.ts';
import { type ChatMessage, type Snapshot, type Summary, ApiError, api, errorText, store } from './api.ts';

export type Connection = 'connecting' | 'live' | 'reconnecting';
interface View {
  snap: Snapshot | null;
  connection: Connection;
  error: string | null;
  /** True when the scorecard came from this phone's storage, not the server. */
  saved: boolean;
  /** Goes up whenever points were awarded, so the leaderboard knows to reload. */
  scoredOvers: number;
}
type Action =
  | { do: 'loaded'; snap: Snapshot; saved: boolean }
  | { do: 'failed'; error: string }
  | { do: 'connection'; to: Connection }
  | { do: 'message'; msg: any }
  | { do: 'reset' };

const START: View = { snap: null, connection: 'connecting', error: null, saved: false, scoredOvers: 0 };
const KEEP = 80;

function onMessage(v: View, msg: any): View {
  const snap = v.snap;
  if (!snap) return v;
  switch (msg.type) {
    case 'ball': {
      const ball = msg as Ball;
      if (ball.seq <= snap.match.state.seq) return v; // already have it
      const newGame = ball.game !== snap.match.state.game;
      const state = applyBall(snap.match.state, ball, snap.match.teams);
      return { ...v, saved: false, snap: { ...snap, match: { ...snap.match, state }, balls: [...snap.balls, ball].slice(-KEEP), summaries: newGame ? [] : snap.summaries } };
    }
    case 'commentary': {
      const lines = new Map((msg.lines as { ballSeq: number; text: string }[]).map((l) => [l.ballSeq, l.text]));
      return { ...v, snap: { ...snap, balls: snap.balls.map((b) => (lines.has(b.seq) ? { ...b, commentary: lines.get(b.seq)!, commentarySource: 'ai' as const } : b)) } };
    }
    case 'chat': {
      const m = msg.message as ChatMessage;
      if (snap.chat.some((c) => c.id === m.id)) return v;
      return { ...v, snap: { ...snap, chat: [...snap.chat, m].slice(-100) } };
    }
    case 'chat_removed': return { ...v, snap: { ...snap, chat: snap.chat.filter((c) => c.id !== msg.id) } };
    case 'summary': {
      const s = msg.summary as Summary;
      if (msg.game !== snap.match.state.game) return v;
      return { ...v, snap: { ...snap, summaries: [...snap.summaries.filter((x) => x.innings !== s.innings), s] } };
    }
    case 'over_result': return { ...v, scoredOvers: v.scoredOvers + 1 };
    default: return v;
  }
}

function reduce(v: View, a: Action): View {
  switch (a.do) {
    case 'loaded': return { ...v, snap: a.snap, saved: a.saved, error: null };
    case 'failed': return { ...v, error: a.error };
    case 'connection': return { ...v, connection: a.to };
    case 'message': return onMessage(v, a.msg);
    case 'reset': return START;
  }
}

/**
 * Loads a match and keeps it live.
 * 1. Fetch a snapshot (score, last balls, chat).
 * 2. Open the WebSocket with since=<last seq we have>.
 * 3. If the connection drops, reconnect with the newest seq. The server replays what we missed.
 */
export function useMatch(matchId: string) {
  const [view, dispatch] = useReducer(reduce, START);
  const [attempt, retry] = useReducer((n: number) => n + 1, 0);

  useEffect(() => {
    let stopped = false;
    let ws: WebSocket | null = null;
    let timer: ReturnType<typeof setTimeout>;
    let failures = 0;
    let lastSeq = 0;
    let heardAt = 0;
    dispatch({ do: 'reset' });

    async function load() {
      const snap = await api<Snapshot>(`/matches/${matchId}`);
      if (stopped) return;
      lastSeq = snap.match.state.seq;
      dispatch({ do: 'loaded', snap, saved: false });
      store.set(`match:${matchId}`, snap);
    }

    function again() {
      if (stopped) return;
      dispatch({ do: 'connection', to: 'reconnecting' });
      // Back off with jitter, so fans who dropped together do not all return in the same instant.
      const delay = Math.min(10_000, 500 * 2 ** failures++) * (0.5 + Math.random() / 2);
      clearTimeout(timer);
      timer = setTimeout(connect, delay);
    }

    async function connect() {
      if (stopped) return;
      if (!lastSeq) {
        try { await load(); } catch (e) {
          if (stopped) return;
          // Use the saved copy only when we truly have no server, not when it said "no such match".
          const notFound = e instanceof ApiError && e.status === 404;
          const saved = notFound ? null : store.get<Snapshot>(`match:${matchId}`);
          if (saved) dispatch({ do: 'loaded', snap: saved, saved: true });
          else dispatch({ do: 'failed', error: errorText(e) });
          return notFound ? undefined : again();
        }
      }
      if (stopped) return;
      const socket = new WebSocket(`${location.origin.replace(/^http/, 'ws')}/ws?matchId=${matchId}&since=${lastSeq}`);
      ws = socket;
      socket.onmessage = (event) => {
        if (stopped || ws !== socket) return;
        heardAt = Date.now();
        const msg = JSON.parse(event.data);
        if (msg.type === 'hello') {
          failures = 0;
          dispatch({ do: 'connection', to: 'live' });
          // Away so long that some balls were pruned: start again from a fresh snapshot.
          if (msg.gap) { lastSeq = 0; ws = null; socket.close(); again(); }
          return;
        }
        if (msg.type === 'ball') lastSeq = msg.seq;
        dispatch({ do: 'message', msg });
      };
      socket.onclose = () => { if (ws === socket) { ws = null; again(); } };
    }

    // A phone that loses signal often never gets a close event, so check for silence ourselves.
    const heartbeat = setInterval(() => {
      if (ws?.readyState !== WebSocket.OPEN) return;
      if (Date.now() - heardAt > 25_000) { const dead = ws; ws = null; dead.close(); again(); } else ws.send('ping');
    }, 10_000);
    const wake = () => {
      if (document.visibilityState === 'visible' && !ws) { failures = 0; clearTimeout(timer); void connect(); }
    };
    window.addEventListener('online', wake);
    document.addEventListener('visibilitychange', wake);
    void connect();
    return () => {
      stopped = true;
      clearTimeout(timer);
      clearInterval(heartbeat);
      window.removeEventListener('online', wake);
      document.removeEventListener('visibilitychange', wake);
      ws?.close();
    };
  }, [matchId, attempt]);

  // Save the scorecard on this phone after every ball, for when there is no signal.
  const { snap, saved } = view;
  // The id check matters: just after switching match, `snap` is still the previous one.
  useEffect(() => { if (snap && !saved && snap.match.id === matchId) store.set(`match:${matchId}`, snap); }, [snap, saved, matchId]);

  return { ...view, retry: useCallback(() => retry(), []) };
}
