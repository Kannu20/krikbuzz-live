/**
 * Our copy of the graders' realtime test. Run it against the live link:
 *   npm run loadtest -- https://your-app.onrender.com 50 30
 * Arguments: base URL, number of clients, seconds to listen.
 */
import { WebSocket } from 'ws';

const [base = 'http://localhost:3000', clientsArg = '50', secondsArg = '30'] = process.argv.slice(2);
const N = Number(clientsArg);
const wsBase = base.replace(/^http/, 'ws').replace(/\/$/, '');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// A health response is timestamped between our request and response. The fastest
// sample's upper bound on server-minus-client clock offset is conservative.
let offsetUpper = Infinity;
for (let i = 0; i < 5; i++) {
  const sent = Date.now();
  const health = await fetch(new URL('/api/health', base), { signal: AbortSignal.timeout(10000) });
  const stamp = health.headers.get('x-server-time-ms');
  if (!health.ok || !stamp || !Number.isFinite(Number(stamp))) throw new Error('Cannot calibrate the server clock');
  offsetUpper = Math.min(offsetUpper, Number(stamp) - sent);
  await health.text();
}
const latency = new Map<number, number>();
/** Our clock and the server's differ, so delay is measured from the first client to hear a ball to each other client. */
const heard = new Map<number, number[]>();
const seqs: number[][] = [];

function open(i: number, query = ''): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`${wsBase}/ws?matchId=demo${query}`);
    const timeout = setTimeout(() => { ws.terminate(); reject(new Error('Timed out waiting for hello')); }, 15000);
    ws.once('close', () => { clearTimeout(timeout); reject(new Error('Closed before hello')); });
    seqs[i] = [];
    ws.on('message', (raw) => {
      const at = performance.now();
      const m = JSON.parse(raw.toString());
      if (m.type === 'hello') { clearTimeout(timeout); resolve(ws); }
      if (m.type !== 'ball') return;
      latency.set(m.seq, Math.max(latency.get(m.seq) ?? 0, Date.now() + offsetUpper - Date.parse(m.at)));
      seqs[i]!.push(m.seq);
      heard.set(m.seq, [...(heard.get(m.seq) ?? []), at]);
    });
    ws.on('error', reject);
  });
}

const sockets = await Promise.all(Array.from({ length: N }, (_, i) => open(i)));
console.log(`${N} clients connected to ${base}. Listening for ${secondsArg} s...`);
await sleep(500);
const from = Math.max(...seqs.flat(), 0); // ignore balls heard while clients were still joining
await sleep(Number(secondsArg) * 1000);
const to = Math.max(...seqs.flat());

const counted = [...heard].filter(([s]) => s > from && s < to);
const worstAge = Math.max(...counted.map(([seq]) => latency.get(seq)!));
const delays = counted.flatMap(([, times]) => times.map((t) => t - Math.min(...times))).sort((a, b) => a - b);
const missed = counted.reduce((n, [, times]) => n + (N - times.length), 0);
const inOrder = seqs.every((s) => s.every((x, i) => i === 0 || x === s[i - 1]! + 1));
const firsts = [...heard].sort((a, b) => a[0] - b[0]).map(([, t]) => Math.min(...t));
const longestGap = Math.max(...firsts.slice(1).map((t, i) => t - firsts[i]!));

// Reconnect: drop one client, wait, come back with its last seq.
sockets[0]!.close();
const last = seqs[0]!.at(-1)!;
await sleep(8000);
const back = await open(N, `&since=${last}`);
await sleep(4000);
const replayed = seqs[N]!;
const replayOk = replayed.length > 2 && replayed.every((s, i) => s === last + 1 + i);
for (const s of [...sockets, back]) s.close();

const p = (q: number) => delays[Math.min(delays.length - 1, Math.floor(delays.length * q))]?.toFixed(1);
const checks: [string, boolean, string][] = [
  ['Every ball reached every client', missed === 0 && counted.length > 0, `${counted.length} balls x ${N} clients, ${missed} missed`],
  ['In order, no gaps or repeats', inOrder, ''],
  ['Ball timestamp to every client under 1 s', counted.length > 0 && worstAge < 1000, `conservative maximum ${worstAge} ms`],
  ['Within 1 s of the first client', (delays.at(-1) ?? Infinity) < 1000, `median ${p(0.5)} ms, p99 ${p(0.99)} ms, worst ${p(1)} ms`],
  ['A ball at least every 3 s', longestGap <= 3000, `longest gap ${Math.round(longestGap)} ms`],
  ['Reconnect replays missed balls', replayOk, `since=${last} gave ${replayed[0]} to ${replayed.at(-1)}`],
];
for (const [name, ok, detail] of checks) console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
process.exit(checks.every(([, ok]) => ok) ? 0 : 1);
