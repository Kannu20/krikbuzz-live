import { createServer } from 'node:http';
import { existsSync } from 'node:fs';
import path from 'node:path';
import compression from 'compression';
import express, { type ErrorRequestHandler } from 'express';
import helmet from 'helmet';
import { type Ball, nextOver } from '../shared/cricket.ts';
import { ask } from './ai/ask.ts';
import { createCommentator } from './ai/commentary.ts';
import { type Llm, createLlm } from './ai/llm.ts';
import { writeSummary } from './ai/summary.ts';
import { createAuth } from './auth.ts';
import { createBus } from './bus.ts';
import { createChat } from './chat.ts';
import type { Db } from './db.ts';
import { HttpError } from './http.ts';
import { createHub } from './hub.ts';
import { type Match, createMatches } from './matches.ts';
import { createPredictions } from './predictions.ts';
import { createPush } from './push.ts';
import { createLimiter } from './ratelimit.ts';
import { startRunner } from './runner.ts';
import { OUTCOMES, type Outcome, type Rng } from './simulator.ts';

export interface AppOptions { db: Db; llm?: Llm; rng?: Rng; redisUrl?: string; simulate?: boolean; webDir?: string }

/** Wires the whole server together. Tests call this too, so they exercise the real thing. */
export async function createApp({ db, llm = createLlm(), rng, redisUrl = '', simulate = true, webDir }: AppOptions) {
  const bus = createBus(redisUrl);
  const limiter = createLimiter(bus.redis);
  const auth = createAuth(db);
  const matches = createMatches(db, bus, rng);
  const predictions = createPredictions(db, matches);
  const chat = createChat(db, bus, llm, limiter);
  const commentator = createCommentator(db, bus, llm);
  const push = await createPush(db);
  await auth.seed();
  await matches.seed();

  // Side effects of a ball. None is awaited by the feed, so none can delay a score.
  matches.onBall((ball, state, match) => {
    const quietly = (what: string, job: Promise<unknown>) => void job.catch((e) => console.error(`[${what}]`, e.message));
    commentator.add(ball, match.teams.flatMap((t) => t.players));
    if (ball.wicket) quietly('push', push.wicket(ball));
    if (ball.inningsComplete) quietly('summary', summarise(ball, match));
    if (ball.seq > 1 && ball.innings === 1 && state.innings[0]!.overs.length === 1 && state.innings[0]!.overs[0]!.balls.length === 1) {
      quietly('prune', matches.prune(ball.matchId, ball.game));
    }

    async function summarise(b: Ball, m: Match) {
      const summary = await writeSummary(state.innings[b.innings - 1]!, m.teams, llm);
      await db.query('INSERT INTO summaries (match_id, game, innings, payload) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING', [b.matchId, b.game, b.innings, JSON.stringify(summary)]);
      bus.publish({ type: 'summary', matchId: b.matchId, game: b.game, summary });
    }
  });

  const app = express();
  app.set('trust proxy', 1); // one proxy (Render, Fly...) in front, so req.ip is the real client
  app.use(helmet({ contentSecurityPolicy: { directives: { 'connect-src': ["'self'", 'ws:', 'wss:'], 'upgrade-insecure-requests': null } } }));
  app.use(compression());

  const api = express.Router();
  api.use(express.json({ limit: '10kb' }));
  const limit = async (key: string, max: number, windowMs: number) => {
    const wait = await limiter.hit(key, max, windowMs);
    if (wait > 0) throw new HttpError(429, 'rate_limited', 'Too many requests. Wait a moment and try again.', { retryAfter: Math.ceil(wait / 1000) });
  };

  api.get('/health', (_req, res) => { res.json({ status: 'ok' }); });

  // ---- auth ----
  api.post('/auth/signup', async (req, res) => {
    await limit(`signup:${req.ip}`, 200, 600_000); // generous: a whole hostel can share one IP
    res.status(201).json(await auth.signup(req.body));
  });
  api.post('/auth/login', async (req, res) => {
    // Per account and address, so guessing one password is slow but nobody else is locked out.
    await limit(`login:${req.ip}:${String(req.body?.email).toLowerCase().slice(0, 254)}`, 30, 300_000);
    res.json(await auth.login(req.body));
  });
  api.get('/auth/me', auth.required, (req, res) => { res.json({ user: req.user }); });

  // ---- matches ----
  const view = (m: Match) => ({
    id: m.id, title: m.title, venue: m.venue, mode: m.mode, teams: m.teams,
    status: m.state.complete ? 'complete' : m.state.seq === 0 ? 'upcoming' : 'live',
    lastSeq: m.state.seq, state: m.state, nextOver: nextOver(m.state),
  });
  api.get('/matches', async (_req, res) => { res.json({ matches: (await matches.list()).map(view) }); });

  api.param('id', async (req, res, next, id) => { res.locals.match = await matches.get(id); next(); });
  const matchOf = (res: express.Response) => res.locals.match as Match;

  /** Everything a phone needs to draw the first screen, in one request. */
  api.get('/matches/:id', async (_req, res) => {
    const m = matchOf(res);
    const [balls, messages, summaries] = await Promise.all([
      matches.ballsSince(m.id, Math.max(0, m.state.seq - 60)),
      chat.recent(m.id),
      db.query('SELECT payload FROM summaries WHERE match_id = $1 AND game = $2 ORDER BY innings', [m.id, m.state.game]),
    ]);
    commentator.touch(m.id);
    // The feed may have moved on while we were reading, so trim to the state we are sending.
    res.json({ match: view(m), balls: balls.filter((b) => b.seq <= m.state.seq), chat: messages, summaries: summaries.map((s) => s.payload) });
  });

  api.get('/matches/:id/balls', async (req, res) => {
    const since = req.query.since === undefined ? 0 : Number(req.query.since);
    if (!Number.isInteger(since) || since < 0 || since > 2_000_000_000) throw new HttpError(400, 'invalid_since', 'since must be a whole number, 0 or more.');
    const m = matchOf(res);
    const [balls, oldestSeq] = await Promise.all([matches.ballsSince(m.id, since), matches.oldestSeq(m.id)]);
    res.json({ balls, oldestSeq, lastSeq: balls.at(-1)?.seq ?? m.state.seq });
  });

  api.post('/matches/:id/simulate', auth.admin, async (req, res) => {
    const { outcome, balls = 1 } = req.body ?? {};
    if (outcome !== undefined && !OUTCOMES.includes(outcome)) throw new HttpError(400, 'invalid_outcome', `outcome must be one of ${OUTCOMES.join(', ')}.`);
    if (!Number.isInteger(balls) || balls < 1 || balls > 12) throw new HttpError(400, 'invalid_balls', 'balls must be a whole number from 1 to 12.');
    const bowled: Ball[] = [];
    for (let i = 0; i < balls; i++) bowled.push(await matches.bowl(matchOf(res).id, outcome as Outcome | undefined));
    res.json({ balls: bowled });
  });

  // ---- predictions ----
  api.post('/matches/:id/predictions', auth.required, async (req, res) => {
    res.status(201).json({ prediction: await predictions.create(matchOf(res).id, req.user!, req.body) });
  });
  api.get('/matches/:id/predictions/me', auth.required, async (req, res) => {
    res.json({ predictions: await predictions.mine(matchOf(res).id, req.user!.id) });
  });
  api.get('/matches/:id/leaderboard', async (_req, res) => {
    res.json({ leaderboard: await predictions.leaderboard(matchOf(res).id) });
  });

  // ---- chat and AI ----
  api.get('/matches/:id/chat', async (_req, res) => { res.json({ messages: await chat.recent(matchOf(res).id) }); });
  api.post('/matches/:id/chat', auth.required, async (req, res) => {
    res.status(201).json({ message: await chat.post(matchOf(res).id, req.user!, req.body) });
  });
  api.post('/matches/:id/ask', auth.optional, async (req, res) => {
    const question = typeof req.body?.question === 'string' ? req.body.question.trim() : '';
    if (!question || question.length > 300) throw new HttpError(400, 'invalid_question', 'Ask a question of 1 to 300 characters.');
    await limit(`ask:${req.user?.id ?? req.ip}`, 20, 60_000);
    const m = matchOf(res);
    res.json(await ask(question, m.state, m.teams, llm));
  });

  // ---- push ----
  api.get('/push/key', (_req, res) => { res.json({ publicKey: push.publicKey }); });
  api.post('/matches/:id/push', async (req, res) => {
    await limit(`push:${req.ip}`, 20, 60_000);
    await push.subscribe(matchOf(res).id, req.body);
    res.status(201).json({ ok: true });
  });
  api.delete('/push', async (req, res) => { await push.unsubscribe(req.body?.endpoint); res.json({ ok: true }); });

  api.use((_req, _res, next) => next(new HttpError(404, 'not_found', 'There is no such endpoint.')));

  const onError: ErrorRequestHandler = (err, _req, res, _next) => {
    if (err instanceof HttpError) {
      if (err.extra.retryAfter) res.set('Retry-After', String(err.extra.retryAfter));
      res.status(err.status).json({ error: err.code, message: err.message, ...err.extra });
    } else if (err?.type === 'entity.parse.failed' || err?.type === 'entity.too.large') {
      res.status(err.status).json({ error: 'invalid_json', message: 'The request body is not valid JSON.' });
    } else {
      console.error('[api]', err);
      res.status(500).json({ error: 'server_error', message: 'Something went wrong on our side. Try again.' });
    }
  };
  app.use('/api', api, onError);

  if (webDir && existsSync(webDir)) {
    app.use('/assets', express.static(path.join(webDir, 'assets'), { immutable: true, maxAge: '1y' }));
    app.use(express.static(webDir, { setHeaders: (res) => { res.set('Cache-Control', 'no-cache'); } }));
    app.get('/{*path}', (_req, res) => { res.sendFile(path.join(webDir, 'index.html')); });
  }

  const server = createServer(app);
  const hub = createHub(server, matches, bus);
  const runner = simulate ? startRunner(db, matches) : null;

  return {
    server, matches, commentator, hub,
    async close() {
      await runner?.stop();
      commentator.stop();
      hub.close();
      await new Promise((r) => { server.close(r); server.closeAllConnections(); });
      await bus.close();
      await db.close();
    },
  };
}
