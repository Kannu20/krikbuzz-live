import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Ball, applyBall, newGame, nextOver, pointsFor } from '../shared/cricket.ts';
import { JAI, MUM } from '../shared/teams.ts';
import { memoryLimiter } from '../server/ratelimit.ts';
import { fakeLlm, startApp, wait } from './helpers.ts';

let app: Awaited<ReturnType<typeof startApp>>;
let admin: string;
let fan: Awaited<ReturnType<typeof app.signup>>;
beforeAll(async () => {
  app = await startApp();
  admin = await app.admin();
  fan = await app.signup('Asha');
  for (let i = 0; i < 9; i++) await app.matches.bowl('demo');
});
afterAll(() => app.close());

describe('health and auth', () => {
  it('health is exactly { status: ok }', async () => {
    expect(await app.call('GET', '/api/health')).toEqual({ status: 200, body: { status: 'ok' } });
  });
  it('signs up, logs in, and never returns the password hash', async () => {
    const creds = { email: 'New.Fan@Test.dev', password: 'secret123' };
    const up = await app.call('POST', '/api/auth/signup', { ...creds, name: 'New Fan', role: 'admin' });
    expect(up.status).toBe(201);
    expect(up.body.user).toEqual({ id: expect.any(String), email: 'new.fan@test.dev', name: 'New Fan', role: 'fan' }); // role in the body is ignored
    expect((await app.call('POST', '/api/auth/login', creds)).body.token).toEqual(expect.any(String));
    expect((await app.call('POST', '/api/auth/signup', { ...creds, name: 'Again' })).status).toBe(409);
    expect((await app.call('POST', '/api/auth/login', { ...creds, password: 'wrong' })).status).toBe(401);
  });
  it('rejects bad input and bad tokens', async () => {
    expect((await app.call('POST', '/api/auth/signup', { email: 'nope', password: 'secret123', name: 'x' })).status).toBe(400);
    expect((await app.call('POST', '/api/auth/signup', { email: 'a@b.co', password: '123', name: 'x' })).status).toBe(400);
    expect((await app.call('GET', '/api/auth/me', undefined, 'garbage')).status).toBe(401);
  });
  it('simulate is admin only', async () => {
    const path = '/api/matches/exhibition/simulate';
    expect((await app.call('POST', path, {})).status).toBe(401);
    expect((await app.call('POST', path, {}, fan.token)).status).toBe(403);
    const r = await app.call('POST', path, { outcome: '6' }, admin);
    expect(r.status).toBe(200);
    expect(r.body.balls[0]).toMatchObject({ type: 'ball', seq: 1, batRuns: 6, score: { runs: 6, wickets: 0, overs: '0.1' } });
  });
});

describe('live feed', () => {
  it('lists matches and returns every ball after seq', async () => {
    expect((await app.call('GET', '/api/matches')).body.matches.map((m: any) => m.id)).toContain('demo');
    const { balls } = (await app.call('GET', '/api/matches/demo/balls?since=4')).body;
    expect(balls[0].seq).toBe(5);
    balls.forEach((b: Ball, i: number) => expect(b.seq).toBe(5 + i));
    expect((await app.call('GET', '/api/matches/demo/balls?since=abc')).status).toBe(400);
    expect((await app.call('GET', '/api/matches/nope/balls')).status).toBe(404);
  });
  it('the stored scorecard equals a replay of the stored balls', async () => {
    const { balls } = (await app.call('GET', '/api/matches/demo/balls?since=0')).body;
    const replayed = balls.reduce((s: any, b: Ball) => applyBall(s, b, [JAI, MUM]), newGame('demo', [JAI, MUM], 1, 'JAI'));
    const { match } = (await app.call('GET', '/api/matches/demo')).body;
    expect(replayed).toEqual(match.state);
    expect(balls.at(-1).score.runs).toBe(balls.reduce((n: number, b: Ball) => n + b.runs, 0));
  });
  it('keeps seq gapless when several balls are bowled at once', async () => {
    const bowled = await Promise.all(Array.from({ length: 10 }, () => app.matches.bowl('demo')));
    const seqs = bowled.map((b) => b.seq).sort((a, b) => a - b);
    seqs.forEach((s, i) => expect(s).toBe(seqs[0]! + i));
  });
});

describe('realtime', () => {
  it('sends every ball to every client, in order', async () => {
    const clients = await Promise.all(Array.from({ length: 50 }, () => app.connect('matchId=demo')));
    const bowled: number[] = [];
    for (let i = 0; i < 5; i++) bowled.push((await app.matches.bowl('demo')).seq);
    for (const c of clients) {
      await c.until(() => c.balls().length === 5);
      expect(c.balls().map((b) => b.seq)).toEqual(bowled);
      c.ws.close();
    }
  });
  it('replays missed balls before live ones, with no gap or repeat, while balls keep coming', async () => {
    const first = await app.connect('matchId=demo');
    const last = (await app.matches.bowl('demo')).seq;
    await first.until(() => first.balls().length === 1);
    first.ws.close();
    for (let i = 0; i < 7; i++) await app.matches.bowl('demo'); // missed while away
    const bowling = (async () => { for (let i = 0; i < 10; i++) await app.matches.bowl('demo'); })();
    const back = await app.connect(`matchId=demo&since=${last}`);
    await bowling;
    await back.until(() => back.balls().length >= 17);
    expect(back.balls().map((b) => b.seq)).toEqual(Array.from({ length: 17 }, (_, i) => last + 1 + i));
    expect(back.heard[0]).toMatchObject({ type: 'hello', gap: false });
    back.ws.close();
  });
  it('replays an absence longer than 5000 balls while other fans stay live', async () => {
    const isolated = await startApp();
    try {
      const sample = (await app.matches.ballsSince('demo', 0, 1))[0]!;
      await isolated.db.query(`INSERT INTO balls
        (match_id, seq, game, innings, over, batter, bowler, bat_runs, extras, payload)
        SELECT 'demo', n, 1, 1, 1, 'Batter', 'Bowler', 0, 0,
               $1::jsonb || jsonb_build_object('seq', n)
        FROM generate_series(1, 5002) AS n`, [JSON.stringify(sample)]);
      await isolated.db.query(`UPDATE matches SET state = state || '{"seq":5002}'::jsonb WHERE id = 'demo'`);
      const { body } = await isolated.call('GET', '/api/matches/demo/balls?since=1');
      expect(body.balls).toHaveLength(5001);
      const live = await isolated.connect('matchId=demo&since=5002');
      const back = await isolated.connect('matchId=demo&since=1');
      await isolated.matches.bowl('demo', '1');
      await live.until(() => live.balls().length === 1);
      await back.until(() => back.balls().at(-1)?.seq === 5003);
      expect(back.balls().map(b => b.seq)).toEqual(Array.from({ length: 5002 }, (_, i) => i + 2));
      live.ws.close();
      back.ws.close();
    } finally { await isolated.close(); }
  });
  it('closes the socket for an unknown match', async () => {
    const c = await app.connect('matchId=nope');
    await c.until(() => c.ws.readyState === c.ws.CLOSED);
  });
});

describe('predictions', () => {
  const next = async () => (await app.call('GET', '/api/matches/demo')).body.match.nextOver;
  it('one per over, locked once it starts, scored when it ends', async () => {
    const other = await app.signup('Ravi');
    const { innings, over } = await next();
    const path = '/api/matches/demo/predictions';
    expect((await app.call('POST', path, { innings, over, bucket: '6-10' })).status).toBe(401);
    expect((await app.call('POST', path, { innings, over, bucket: '7-9' }, fan.token)).status).toBe(400);
    expect((await app.call('POST', path, { innings, over: over + 8, bucket: '0-5' }, fan.token)).status).toBe(400);
    expect((await app.call('POST', path, { innings, over: over - 1, bucket: '0-5' }, fan.token)).body.error).toBe('over_locked');

    // Ten identical requests at once: the database lets exactly one through.
    const tries = await Promise.all(Array.from({ length: 10 }, () => app.call('POST', path, { innings, over, bucket: '6-10' }, fan.token)));
    expect(tries.map((t) => t.status).sort()).toEqual([201, ...Array(9).fill(409)]);

    // Bowl into the over: the first delivery locks it.
    let ball: Ball;
    do ball = await app.matches.bowl('demo', '1'); while (ball.over < over);
    expect((await app.call('POST', path, { innings, over, bucket: '0-5' }, other.token)).body.error).toBe('over_locked');
    do ball = await app.matches.bowl('demo', '1'); while (!ball.overComplete);

    const runs = 6;
    const mine = (await app.call('GET', `${path}/me`, undefined, fan.token)).body.predictions[0];
    expect(mine).toMatchObject({ over, status: 'scored', runs, points: pointsFor('6-10', runs) });
    expect((await app.call('GET', '/api/matches/demo/leaderboard')).body.leaderboard[0]).toMatchObject({ rank: 1, name: 'Asha', points: 10 });
  });
  it('voids predictions for overs that are never bowled', async () => {
    const m = async () => (await app.call('GET', '/api/matches/exhibition')).body.match;
    for (let i = 0; i < 5; i++) await app.matches.bowl('exhibition', '0'); // finish over 1
    for (let i = 0; i < 6; i++) await app.matches.bowl('exhibition', 'W');
    const { innings, over } = nextOver((await m()).state);
    const predict = (o: number) => app.call('POST', '/api/matches/exhibition/predictions', { innings, over: o, bucket: '0-5' }, fan.token);
    expect((await predict(over + 1)).status).toBe(400);
    expect((await predict(over)).status).toBe(201);
    await app.matches.bowl('exhibition', 'W');
    expect((await predict(over + 1)).status).toBe(201);
    for (let i = 0; i < 3; i++) await app.matches.bowl('exhibition', 'W');
    const mine = (await app.call('GET', '/api/matches/exhibition/predictions/me', undefined, fan.token)).body.predictions;
    expect(mine.map((p: any) => [p.over, p.status, p.points])).toEqual([[over + 1, 'void', 0], [over, 'scored', 10]]);
  });
});

describe('chat', () => {
  const path = '/api/matches/demo/chat';
  it('delivers live, blocks abuse with 422, limits to 5 in 10 seconds', async () => {
    const c = await app.connect('matchId=demo');
    const u = await app.signup('Chatty');
    expect((await app.call('POST', path, { text: 'hi' })).status).toBe(401);
    expect((await app.call('POST', path, { text: '   ' }, u.token)).status).toBe(400);
    expect((await app.call('POST', path, { text: 'What a shot!' }, u.token)).status).toBe(201);
    expect((await app.call('POST', path, { text: 'you are an idiot' }, u.token)).status).toBe(422);
    for (let i = 0; i < 3; i++) expect((await app.call('POST', path, { text: `msg ${i}` }, u.token)).status).toBe(201);
    const sixth = await app.call('POST', path, { text: 'one too many' }, u.token);
    expect(sixth.status).toBe(429);
    expect(sixth.body.retryAfter).toBeGreaterThan(0);
    await c.until(() => c.heard.filter((m) => m.type === 'chat').length === 4);
    expect(c.heard.find((m) => m.type === 'chat').message).toMatchObject({ name: 'Chatty', text: 'What a shot!' });
    c.ws.close();
  });
  it('the window slides', async () => {
    let t = 0;
    const l = memoryLimiter(() => t);
    for (let i = 0; i < 5; i++) { expect(await l.hit('k', 5, 10_000)).toBe(0); t += 1000; }
    expect(await l.hit('k', 5, 10_000)).toBe(5000);
    t = 10_000;
    expect(await l.hit('k', 5, 10_000)).toBe(0);
    expect(await l.hit('k', 5, 10_000)).toBeGreaterThan(0);
  });
});

describe('ask', () => {
  it('answers from data and refuses the rest', async () => {
    const ok = await app.call('POST', '/api/matches/demo/ask', { question: 'who is the top scorer?' });
    expect(ok.status).toBe(200);
    expect(ok.body.answer).toMatch(/top scorer/);
    expect((await app.call('POST', '/api/matches/demo/ask', { question: 'who will win the world cup?' })).body.answered).toBe(false);
    expect((await app.call('POST', '/api/matches/demo/ask', {})).status).toBe(400);
  });
});

it('push only accepts real push services', async () => {
  const keys = { p256dh: 'x', auth: 'y' };
  expect((await app.call('POST', '/api/matches/demo/push', { endpoint: 'https://169.254.169.254/latest', keys })).status).toBe(400);
  expect((await app.call('POST', '/api/matches/demo/push', { endpoint: 'https://fcm.googleapis.com/fcm/send/abc', keys })).status).toBe(201);
});

describe('with a model', () => {
  it('AI commentary arrives after the ball, is stored, and invented lines are dropped', async () => {
    const ai = await startApp(fakeLlm((r) => {
      if (!r.system.includes('commentator')) return null;
      const balls = JSON.parse(r.user) as { seq: number; batter: string }[];
      return { lines: balls.map((b, i) => ({ seq: b.seq, text: i === 0 ? `${b.batter} is looking very comfortable out there.` : `${b.batter} reaches 999 today.` })) };
    }));
    try {
      const c = await ai.connect('matchId=demo');
      await ai.matches.bowl('demo', '1');
      await ai.matches.bowl('demo', '1');
      await c.until(() => c.balls().length === 2);
      expect(c.balls()[0].commentarySource).toBe('template');
      await ai.commentator.flush('demo');
      await c.until(() => c.heard.some((m) => m.type === 'commentary'));
      expect(c.heard.find((m) => m.type === 'commentary').lines).toHaveLength(1);
      const { balls } = (await ai.call('GET', '/api/matches/demo/balls?since=0')).body;
      expect(balls.map((b: Ball) => b.commentarySource)).toEqual(['ai', 'template']);
      c.ws.close();
    } finally { await ai.close(); }
  });
  it('the model can block chat the word list misses, including a slow verdict before broadcast', async () => {
    let delay = 0;
    const slow = fakeLlm(() => null);
    slow.json = async (r) => { await wait(delay); return { block: r.user.includes('nasty') }; };
    const ai = await startApp(slow);
    try {
      const u = await ai.signup();
      const c = await ai.connect('matchId=demo');
      expect((await ai.call('POST', '/api/matches/demo/chat', { text: 'subtle nasty thing' }, u.token)).status).toBe(422);
      delay = 1800;
      expect((await ai.call('POST', '/api/matches/demo/chat', { text: 'another nasty thing' }, u.token)).status).toBe(422);
      expect(c.heard.some((m) => m.type === 'chat')).toBe(false);
      expect((await ai.call('GET', '/api/matches/demo/chat')).body.messages).toHaveLength(0);
      c.ws.close();
    } finally { await ai.close(); }
  });
});
