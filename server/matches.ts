import {
  type Ball, type MatchState, type Team, applyDelivery, bucketOf, currentInnings, isLegal, newGame, pointsFor, scoreOf, BUCKETS,
} from '../shared/cricket.ts';
import { SEED_MATCHES } from '../shared/teams.ts';
import { templateLine } from './ai/commentary.ts';
import type { Bus } from './bus.ts';
import { config } from './config.ts';
import type { Db, Query } from './db.ts';
import { HttpError } from './http.ts';
import { type Outcome, type Rng, nextDelivery, readyState } from './simulator.ts';

export interface Match { id: string; title: string; venue: string; mode: 'auto' | 'manual'; teams: Team[]; state: MatchState }
type Listener = (ball: Ball, state: MatchState, match: Match) => void;

export function createMatches(db: Db, bus: Bus, rng: Rng = Math.random) {
  const listeners: Listener[] = [];

  async function get(id: string, q: Query = db.query, lock = ''): Promise<Match> {
    const [row] = await q(`SELECT * FROM matches WHERE id = $1 ${lock}`, [id]);
    if (!row) throw new HttpError(404, 'match_not_found', 'There is no match with this id.');
    return row as Match;
  }

  /** Score every prediction for an over that just ended, inside the ball's transaction. */
  async function settle(q: Query, after: MatchState, ball: Ball) {
    const key = [ball.matchId, ball.game, ball.innings, ball.over];
    const over = after.innings[ball.innings - 1]!.overs.at(-1)!;
    const points = BUCKETS.map((b) => pointsFor(b, over.runs));
    const scored = await q(
      `UPDATE predictions SET status = 'scored', runs = $5,
         points = CASE bucket WHEN '0-5' THEN $6::int WHEN '6-10' THEN $7::int ELSE $8::int END
       WHERE match_id = $1 AND game = $2 AND innings = $3 AND over = $4 AND status = 'open' RETURNING id`,
      [...key, over.runs, ...points]);
    // Overs that will never be bowled (all out, or target reached) are void: no points either way.
    if (ball.inningsComplete) {
      await q(`UPDATE predictions SET status = 'void' WHERE match_id = $1 AND game = $2 AND innings = $3 AND status = 'open'`, key.slice(0, 3));
    }
    return { type: 'over_result', matchId: ball.matchId, game: ball.game, innings: ball.innings, over: ball.over, runs: over.runs, bucket: bucketOf(over.runs), scored: scored.length };
  }

  /**
   * Bowl one ball. The ONLY code path that changes a score.
   *
   * The row lock (FOR UPDATE) makes balls strictly one-at-a-time across every server
   * instance, and makes "is this over still open?" safe to answer in predictions.ts.
   * The ball, the score and the prediction points commit together or not at all.
   */
  async function bowl(matchId: string, force?: Outcome): Promise<Ball> {
    const { ball, after, match, overResult } = await db.tx(async (q) => {
      const match = await get(matchId, q, 'FOR UPDATE');
      const before = readyState(match.state, match.teams);
      const inn = currentInnings(before);
      const delivery = nextDelivery(before, match.teams, rng, force);
      const after = applyDelivery(before, delivery, match.teams);
      const done = after.innings[inn.number - 1]!;
      const runs = delivery.batRuns + delivery.extras;
      const over = Math.floor(inn.legalBalls / 6) + 1;

      const ball: Ball = {
        type: 'ball', matchId, seq: after.seq, game: after.game, innings: inn.number, over,
        label: `${over - 1}.${(inn.legalBalls % 6) + 1}`,
        legal: isLegal(delivery), runs, ...delivery,
        batter: inn.striker, nonStriker: inn.nonStriker,
        battingTeam: inn.batting, bowlingTeam: inn.bowling, freeHit: inn.freeHit,
        score: scoreOf(done), target: inn.target,
        overComplete: !done.overInProgress, inningsComplete: done.complete,
        matchComplete: after.complete, result: after.result,
        commentary: '', commentarySource: 'template', at: new Date().toISOString(),
      };
      ball.commentary = templateLine(ball);

      await q(
        `INSERT INTO balls (match_id, seq, game, innings, over, batter, bowler, bat_runs, extras, extra_type, wicket_kind, payload)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
        [matchId, ball.seq, ball.game, ball.innings, over, ball.batter, ball.bowler, ball.batRuns, ball.extras, ball.extraType, ball.wicket?.kind ?? null, JSON.stringify(ball)]);
      await q('UPDATE matches SET state = $2 WHERE id = $1', [matchId, JSON.stringify(after)]);
      const overResult = ball.overComplete ? await settle(q, after, ball) : null;
      return { ball, after, match, overResult };
    });

    // Only after the commit: fans never see a ball that could still be rolled back.
    bus.publish(ball);
    if (overResult) bus.publish(overResult);
    for (const fn of listeners) fn(ball, after, match);
    return ball;
  }

  return {
    get, bowl,
    onBall: (fn: Listener) => void listeners.push(fn),

    list: async (): Promise<Match[]> => (await db.query('SELECT * FROM matches ORDER BY mode, id')) as Match[],

    /** Every stored ball after `since`, in order. */
    async ballsSince(matchId: string, since: number, limit = 5000): Promise<Ball[]> {
      const rows = await db.query('SELECT payload FROM balls WHERE match_id = $1 AND seq > $2 ORDER BY seq LIMIT $3', [matchId, since, limit]);
      return rows.map((r) => r.payload as Ball);
    },

    async oldestSeq(matchId: string): Promise<number> {
      const [r] = await db.query('SELECT min(seq) AS seq FROM balls WHERE match_id = $1', [matchId]);
      return Number(r?.seq ?? 0);
    },

    /** Drop demo games nobody can still be catching up on. Predictions and points are kept. */
    async prune(matchId: string, currentGame: number) {
      const cutoff = currentGame - config.keepGames;
      await db.query('DELETE FROM balls WHERE match_id = $1 AND game < $2', [matchId, cutoff]);
      await db.query('DELETE FROM summaries WHERE match_id = $1 AND game < $2', [matchId, cutoff]);
    },

    async seed() {
      for (const m of SEED_MATCHES) {
        const state = newGame(m.id, m.teams, 1, m.teams[0]!.short);
        await db.query(
          `INSERT INTO matches (id, title, venue, mode, teams, state) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (id) DO NOTHING`,
          [m.id, m.title, m.venue, m.mode, JSON.stringify(m.teams), JSON.stringify(state)]);
      }
    },
  };
}
export type Matches = ReturnType<typeof createMatches>;
