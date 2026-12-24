import type { Server } from 'node:http';
import { WebSocket, WebSocketServer } from 'ws';
import type { Ball } from '../shared/cricket.ts';
import type { Bus, Message } from './bus.ts';
import type { Matches } from './matches.ts';

const RING_SIZE = 1000;
const MAX_BUFFERED = 1_000_000; // bytes queued for one slow phone before we drop it

/** Everyone on this instance watching one match. */
interface Room {
  clients: Set<WebSocket>;
  /** Recent balls as ready-to-send text, oldest first, with no gaps. */
  ring: { seq: number; text: string }[];
  lastSeq: number;
  heardAt: number;
  /** Everything that touches this room runs through this chain, one step at a time. */
  queue: Promise<void>;
}

/**
 * The WebSocket hub.
 *
 * Ordering guarantee: joins and balls for a match go through one queue. A join
 * therefore replays up to exactly room.lastSeq and only then becomes a live client,
 * so the next ball it receives is lastSeq + 1. No gap, no duplicate, no reordering.
 */
export function createHub(server: Server, matches: Matches, bus: Bus) {
  // No compression: ball messages are small, and deflating per client would cost more than it saves.
  const wss = new WebSocketServer({ noServer: true, maxPayload: 1024, perMessageDeflate: false });
  const rooms = new Map<string, Room>();
  const alive = new WeakSet<WebSocket>();

  function send(ws: WebSocket, text: string) {
    if (ws.readyState !== WebSocket.OPEN) return;
    // One stalled connection must not eat the server's memory. It reconnects and catches up by seq.
    if (ws.bufferedAmount > MAX_BUFFERED) return ws.terminate();
    ws.send(text);
  }
  const broadcast = (room: Room, text: string) => { for (const ws of room.clients) send(ws, text); };

  function enqueue(room: Room, step: () => Promise<void> | void) {
    room.queue = room.queue.then(step).catch((e) => console.error('[hub]', e));
    return room.queue;
  }

  function roomFor(matchId: string): Room {
    let room = rooms.get(matchId);
    if (!room) {
      const created: Room = { clients: new Set(), ring: [], lastSeq: 0, heardAt: 0, queue: Promise.resolve() };
      rooms.set(matchId, room = created);
      enqueue(created, async () => {
        const latest = (await matches.get(matchId)).state.seq;
        for (const b of await matches.ballsSince(matchId, Math.max(0, latest - RING_SIZE))) remember(created, b);
        created.lastSeq = Math.max(created.lastSeq, latest);
      });
    }
    return room;
  }

  function remember(room: Room, ball: Ball): string {
    const text = JSON.stringify(ball);
    room.ring.push({ seq: ball.seq, text });
    if (room.ring.length > RING_SIZE) room.ring.shift();
    room.lastSeq = ball.seq;
    room.heardAt = Date.now();
    return text;
  }

  function onBall(ball: Ball) {
    const room = roomFor(ball.matchId);
    void enqueue(room, async () => {
      if (ball.seq <= room.lastSeq) return; // already sent
      // A jump means we missed something (Redis blip, or two instances publishing at once). Read it back.
      const due = ball.seq === room.lastSeq + 1 ? [ball] : await matches.ballsSince(ball.matchId, room.lastSeq);
      for (const b of due) broadcast(room, remember(room, b)); // stringify once, send to all
    });
  }

  function onCommentary(msg: Message) {
    const room = rooms.get(msg.matchId);
    if (!room) return;
    void enqueue(room, () => {
      for (const line of msg.lines as { ballSeq: number; text: string }[]) {
        const entry = room.ring.find((r) => r.seq === line.ballSeq);
        if (entry) entry.text = JSON.stringify({ ...JSON.parse(entry.text), commentary: line.text, commentarySource: 'ai' });
      }
      broadcast(room, JSON.stringify(msg));
    });
  }

  bus.subscribe((msg) => {
    if (msg.type === 'ball') return onBall(msg as unknown as Ball);
    if (msg.type === 'commentary') return onCommentary(msg);
    if (msg.type === 'watching') return;
    const room = rooms.get(msg.matchId);
    if (room) void enqueue(room, () => broadcast(room, JSON.stringify(msg)));
  });

  async function join(ws: WebSocket, matchId: string, since: number | null) {
    const room = roomFor(matchId);
    await enqueue(room, async () => {
      if (ws.readyState !== WebSocket.OPEN) return;
      const oldest = room.ring[0]?.seq ?? room.lastSeq + 1;
      // since > lastSeq can only come from a different database (or a bug): treat it as a fresh start.
      const from = since === null || since > room.lastSeq ? room.lastSeq : since;
      const missed = from + 1 >= oldest ? room.ring.filter((r) => r.seq > from).map((r) => r.text)
        : (await matches.ballsSince(matchId, from)).filter((b) => b.seq <= room.lastSeq).map((b) => JSON.stringify(b));
      const firstSeq = missed[0] ? (JSON.parse(missed[0]) as Ball).seq : from + 1;
      send(ws, JSON.stringify({
        type: 'hello', matchId, lastSeq: room.lastSeq, replaying: missed.length,
        // True if the fan was away so long that some balls have been pruned: reload the snapshot.
        gap: (since !== null && since > room.lastSeq) || firstSeq > from + 1,
      }));
      for (const text of missed) send(ws, text);
      room.clients.add(ws);
      announceWatching(matchId);
    });
  }

  server.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (url.pathname !== '/ws') return void socket.destroy();
    wss.handleUpgrade(req, socket, head, async (ws) => {
      alive.add(ws);
      ws.on('pong', () => alive.add(ws));
      ws.on('error', () => ws.terminate());
      // The feed is one-way. The only thing a client says is a heartbeat, for proxies that count idle sockets.
      ws.on('message', () => { alive.add(ws); send(ws, '{"type":"pong"}'); });
      const matchId = url.searchParams.get('matchId') ?? '';
      const raw = url.searchParams.get('since');
      const since = raw !== null && /^\d{1,9}$/.test(raw) ? Number(raw) : null;
      ws.on('close', () => rooms.get(matchId)?.clients.delete(ws));
      try {
        await matches.get(matchId);
        await join(ws, matchId, since);
      } catch {
        ws.close(4404, 'match not found');
      }
    });
  });

  /** Tells whichever instance writes AI commentary that somebody is actually looking. */
  const announceWatching = (matchId: string) => bus.publish({ type: 'watching', matchId });

  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      if (!alive.has(ws)) { ws.terminate(); continue; }
      alive.delete(ws);
      ws.ping();
    }
    for (const [id, room] of rooms) if (room.clients.size) announceWatching(id);
  }, 25_000);

  /**
   * Safety net for several instances: if Redis is down, balls bowled elsewhere never reach us.
   * When a watched match goes quiet for longer than one ball, ask Postgres directly.
   */
  const catchUp = bus.redis ? setInterval(() => {
    for (const [id, room] of rooms) {
      if (!room.clients.size || Date.now() - room.heardAt < 2800) continue;
      void enqueue(room, async () => {
        for (const b of await matches.ballsSince(id, room.lastSeq)) broadcast(room, remember(room, b));
      });
    }
  }, 500) : undefined;

  return {
    clientCount: () => wss.clients.size,
    close() {
      clearInterval(heartbeat);
      clearInterval(catchUp);
      for (const ws of wss.clients) ws.close(1012, 'restarting'); // browsers reconnect with their last seq
      wss.close();
    },
  };
}
export type Hub = ReturnType<typeof createHub>;
