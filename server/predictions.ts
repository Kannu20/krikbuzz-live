import { type Bucket, type MatchState, BUCKETS, MAX_OVERS, currentInnings, nextOver } from '../shared/cricket.ts';
import type { User } from './auth.ts';
import { config } from './config.ts';
import type { Db } from './db.ts';
import { HttpError } from './http.ts';
import type { Matches } from './matches.ts';

const locked = () => new HttpError(409, 'over_locked', 'That over has already started. Predict the next one.');
const early = () => new HttpError(400, 'too_early', 'That over is too far ahead. Predict the next one.');

/** Which game an (innings, over) belongs to, or an error if it is not open. Pure, so easy to test. */
export function resolveOver(s: MatchState, innings: number, over: number, lookahead: number): number {
  const next = nextOver(s);
  if (next.innings === innings && next.over === over) return next.game;
  if (s.complete) throw innings === 1 && over > 1 ? early() : locked();
  const inn = currentInnings(s);
  if (innings < inn.number) throw locked();
  if (innings === inn.number) {
    const started = inn.overs.length; // overs with at least one delivery
    if (over <= started) throw locked();
    if (over > started + lookahead) throw early();
    return s.game;
  }
  // First over of the chase, while the first innings is on its last overs.
  if (over === 1 && inn.overs.length + lookahead > MAX_OVERS) return s.game;
  throw early();
}

export function createPredictions(db: Db, matches: Matches) {
  return {
    async create(matchId: string, user: User, body: any) {
      const { innings, over, bucket } = body ?? {};
      if (innings !== 1 && innings !== 2) throw new HttpError(400, 'invalid_innings', 'innings must be 1 or 2.');
      if (!Number.isInteger(over) || over < 1 || over > MAX_OVERS) throw new HttpError(400, 'invalid_over', `over must be a whole number from 1 to ${MAX_OVERS}.`);
      if (!BUCKETS.includes(bucket)) throw new HttpError(400, 'invalid_bucket', `bucket must be one of ${BUCKETS.join(', ')}.`);
      return db.tx(async (q) => {
        // FOR SHARE waits for any ball being bowled, and holds the next one until we commit.
        // So an over cannot start between "is it open?" and the INSERT.
        const match = await matches.get(matchId, q, 'FOR SHARE');
        const game = resolveOver(match.state, innings, over, config.predictionLookahead);
        const [row] = await q(
          `INSERT INTO predictions (match_id, game, innings, over, user_id, bucket) VALUES ($1,$2,$3,$4,$5,$6)
           ON CONFLICT DO NOTHING RETURNING id, game, innings, over, bucket, status, points, runs`,
          [matchId, game, innings, over, user.id, bucket as Bucket]);
        if (!row) throw new HttpError(409, 'already_predicted', 'You have already predicted this over.');
        return { ...row, id: Number(row.id) };
      });
    },

    mine: (matchId: string, userId: string) => db.query(
      `SELECT game, innings, over, bucket, status, points, runs FROM predictions
       WHERE match_id = $1 AND user_id = $2 ORDER BY id DESC LIMIT 20`, [matchId, userId]),

    async leaderboard(matchId: string, limit = 20) {
      const rows = await db.query(
        `SELECT RANK() OVER (ORDER BY SUM(p.points) DESC) AS rank, u.id AS "userId", u.name,
                SUM(p.points) AS points, COUNT(*) AS predictions, COUNT(*) FILTER (WHERE p.points = 10) AS exact
         FROM predictions p JOIN users u ON u.id = p.user_id
         WHERE p.match_id = $1 AND p.status = 'scored'
         GROUP BY u.id, u.name ORDER BY points DESC, exact DESC, u.name LIMIT $2`, [matchId, limit]);
      // Postgres returns SUM/COUNT as strings (bigint), so convert.
      return rows.map((r) => ({ rank: Number(r.rank), userId: r.userId, name: r.name, points: Number(r.points), predictions: Number(r.predictions), exact: Number(r.exact) }));
    },
  };
}
export type Predictions = ReturnType<typeof createPredictions>;
