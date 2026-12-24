/**
 * The scoring engine. Pure functions only: no clock, no randomness, no I/O.
 *
 * The server uses it to keep the official score. The browser uses the SAME code
 * to update its scorecard from each ball, so the two can never disagree about
 * how a wide or a run-out is counted.
 */

export const MAX_OVERS = 20;
export const BALLS_PER_INNINGS = MAX_OVERS * 6;

export type ExtraType = 'wide' | 'noball' | 'bye' | 'legbye';
export type WicketKind = 'bowled' | 'caught' | 'lbw' | 'run out' | 'stumped';
export interface Wicket { kind: WicketKind; player: string; fielder: string | null }

export interface Team { name: string; short: string; players: string[]; bowlers: string[] }

/** What physically happened. Everything else on a Ball is derived from this. */
export interface Delivery {
  bowler: string;
  batRuns: number;
  extras: number;
  extraType: ExtraType | null;
  wicket: Wicket | null;
  /** Descriptive facts recorded by the simulator, so commentary has something true to say. */
  length: string;
  shot: string;
  zone: string | null;
}

export interface Score { runs: number; wickets: number; legalBalls: number; overs: string; runRate: number }

/** The message stored in the database and sent over the WebSocket. */
export interface Ball extends Delivery {
  type: 'ball';
  matchId: string;
  seq: number;
  /** The demo match loops forever; `game` says which run of the loop this is. */
  game: number;
  innings: number;
  /** 1-based over number: the first over is 1. Predictions use the same numbering. */
  over: number;
  /** Position in the over as fans write it, e.g. "4.3" = 4 overs done, 3rd legal ball. */
  label: string;
  legal: boolean;
  runs: number;
  batter: string;
  nonStriker: string;
  battingTeam: string;
  bowlingTeam: string;
  freeHit: boolean;
  score: Score;
  target: number | null;
  overComplete: boolean;
  inningsComplete: boolean;
  matchComplete: boolean;
  result: string | null;
  commentary: string;
  commentarySource: 'template' | 'ai';
  at: string;
}

export interface BatterLine {
  name: string; runs: number; balls: number; fours: number; sixes: number;
  out: boolean; howOut: string;
}
export interface BowlerLine {
  name: string; legalBalls: number; runs: number; wickets: number; maidens: number; overRuns: number;
}
export interface OverLine { over: number; runs: number; wickets: number; bowler: string; balls: string[] }

export interface Innings {
  number: number;
  batting: string;
  bowling: string;
  runs: number; wickets: number; legalBalls: number;
  extras: { wides: number; noBalls: number; byes: number; legByes: number };
  batters: BatterLine[];
  bowlers: BowlerLine[];
  striker: string; nonStriker: string;
  bowler: string | null; lastOverBowler: string | null;
  freeHit: boolean;
  target: number | null;
  /** Finished overs, plus the current one once its first delivery is bowled. */
  overs: OverLine[];
  overInProgress: boolean;
  fallOfWickets: { player: string; runs: number; wicket: number; label: string }[];
  complete: boolean;
}

export interface MatchState {
  matchId: string; game: number; seq: number;
  innings: Innings[];
  complete: boolean; result: string | null;
}

// ---------- small helpers ----------

export const oversText = (legalBalls: number) => `${Math.floor(legalBalls / 6)}.${legalBalls % 6}`;
/** Runs per over (also a bowler's economy). Uses real balls, so 4.3 overs is 4.5, not 4.3. */
export const ratePerOver = (runs: number, legalBalls: number) =>
  legalBalls === 0 ? 0 : Math.round((runs * 600) / legalBalls) / 100;
export const strikeRate = (runs: number, balls: number) =>
  balls === 0 ? 0 : Math.round((runs * 1000) / balls) / 10;
export const currentInnings = (s: MatchState) => s.innings[s.innings.length - 1]!;
export const extrasTotal = (i: Innings) => i.extras.wides + i.extras.noBalls + i.extras.byes + i.extras.legByes;
export const scoreOf = (i: Innings): Score => ({
  runs: i.runs, wickets: i.wickets, legalBalls: i.legalBalls,
  overs: oversText(i.legalBalls), runRate: ratePerOver(i.runs, i.legalBalls),
});
export const isLegal = (d: Pick<Delivery, 'extraType'>) => d.extraType !== 'wide' && d.extraType !== 'noball';

/** Short symbol for the over strip: 4, 6, W, wd, 2nb, 1lb, or a dot. */
export function symbol(d: Pick<Delivery, 'batRuns' | 'extras' | 'extraType' | 'wicket'>): string {
  if (d.wicket) return 'W';
  const total = d.batRuns + d.extras;
  if (d.extraType === 'wide') return total > 1 ? `${total}wd` : 'wd';
  if (d.extraType === 'noball') return total > 1 ? `${total}nb` : 'nb';
  if (d.extraType === 'bye') return `${total}b`;
  if (d.extraType === 'legbye') return `${total}lb`;
  return total === 0 ? '•' : String(total);
}

const newBatter = (name: string): BatterLine =>
  ({ name, runs: 0, balls: 0, fours: 0, sixes: 0, out: false, howOut: 'not out' });

function newInnings(number: number, batting: Team, bowling: Team, target: number | null): Innings {
  const [a, b] = [batting.players[0]!, batting.players[1]!];
  return {
    number, batting: batting.short, bowling: bowling.short,
    runs: 0, wickets: 0, legalBalls: 0,
    extras: { wides: 0, noBalls: 0, byes: 0, legByes: 0 },
    batters: [newBatter(a), newBatter(b)], bowlers: [],
    striker: a, nonStriker: b, bowler: null, lastOverBowler: null,
    freeHit: false, target, overs: [], overInProgress: false, fallOfWickets: [], complete: false,
  };
}

const find = (teams: Team[], short: string) => teams.find((t) => t.short === short)!;
const other = (teams: Team[], short: string) => teams.find((t) => t.short !== short)!;

export function newGame(matchId: string, teams: Team[], game: number, battingFirst: string, seq = 0): MatchState {
  return {
    matchId, game, seq,
    innings: [newInnings(1, find(teams, battingFirst), other(teams, battingFirst), null)],
    complete: false, result: null,
  };
}

function howOut(w: Wicket, bowler: string): string {
  switch (w.kind) {
    case 'bowled': return `b ${bowler}`;
    case 'lbw': return `lbw b ${bowler}`;
    case 'caught': return w.fielder === bowler ? `c & b ${bowler}` : `c ${w.fielder} b ${bowler}`;
    case 'stumped': return `st ${w.fielder} b ${bowler}`;
    case 'run out': return `run out (${w.fielder})`;
  }
}

/** Apply one delivery to the match. Returns a new state; never mutates the input. */
export function applyDelivery(prev: MatchState, d: Delivery, teams: Team[]): MatchState {
  const s = structuredClone(prev);
  const inn = currentInnings(s);
  if (s.complete || inn.complete) throw new Error('This match is already complete');
  const legal = isLegal(d);
  const total = d.batRuns + d.extras;

  // A new over starts with its first delivery, even if that delivery is a wide.
  if (!inn.overInProgress) {
    inn.overs.push({ over: Math.floor(inn.legalBalls / 6) + 1, runs: 0, wickets: 0, bowler: d.bowler, balls: [] });
    inn.overInProgress = true;
    inn.bowler = d.bowler;
  }
  const over = inn.overs[inn.overs.length - 1]!;
  let bowler = inn.bowlers.find((b) => b.name === d.bowler);
  if (!bowler) inn.bowlers.push(bowler = { name: d.bowler, legalBalls: 0, runs: 0, wickets: 0, maidens: 0, overRuns: 0 });
  const batter = inn.batters.find((b) => b.name === inn.striker)!;

  // Team
  inn.runs += total;
  over.runs += total;
  over.balls.push(symbol(d));
  if (d.extraType === 'wide') inn.extras.wides += d.extras;
  if (d.extraType === 'noball') inn.extras.noBalls += d.extras;
  if (d.extraType === 'bye') inn.extras.byes += d.extras;
  if (d.extraType === 'legbye') inn.extras.legByes += d.extras;

  // Batter: a wide is not a ball faced, a no-ball is.
  batter.runs += d.batRuns;
  if (d.extraType !== 'wide') batter.balls += 1;
  if (d.batRuns === 4) batter.fours += 1;
  if (d.batRuns === 6) batter.sixes += 1;

  // Bowler: byes and leg-byes are not the bowler's fault.
  const conceded = d.batRuns + (d.extraType === 'wide' || d.extraType === 'noball' ? d.extras : 0);
  bowler.runs += conceded;
  bowler.overRuns += conceded;
  if (legal) { inn.legalBalls += 1; bowler.legalBalls += 1; }

  // Strike changes when the batters physically ran an odd number.
  const ran = d.batRuns + (d.extraType === 'wide' ? d.extras - 1 : d.extraType === 'noball' ? 0 : d.extras);
  if (ran % 2 === 1) [inn.striker, inn.nonStriker] = [inn.nonStriker, inn.striker];

  if (d.wicket) {
    const w = d.wicket;
    inn.wickets += 1;
    over.wickets += 1;
    if (w.kind !== 'run out') bowler.wickets += 1;
    const out = inn.batters.find((b) => b.name === w.player)!;
    out.out = true;
    out.howOut = howOut(w, d.bowler);
    inn.fallOfWickets.push({ player: w.player, runs: inn.runs, wicket: inn.wickets, label: oversText(inn.legalBalls) });
    const next = find(teams, inn.batting).players[inn.batters.length];
    if (inn.wickets < 10 && next) {
      inn.batters.push(newBatter(next));
      if (inn.striker === w.player) inn.striker = next; else inn.nonStriker = next;
    }
  }

  // A free hit follows a no-ball, and survives a wide.
  inn.freeHit = d.extraType === 'noball' || (inn.freeHit && d.extraType === 'wide');

  if (legal && inn.legalBalls % 6 === 0) {
    if (bowler.overRuns === 0) bowler.maidens += 1;
    bowler.overRuns = 0;
    inn.overInProgress = false;
    inn.lastOverBowler = d.bowler;
    [inn.striker, inn.nonStriker] = [inn.nonStriker, inn.striker];
  }

  const chased = inn.target !== null && inn.runs >= inn.target;
  if (inn.wickets === 10 || inn.legalBalls === BALLS_PER_INNINGS || chased) {
    inn.complete = true;
    inn.overInProgress = false;
    if (inn.number === 1) {
      s.innings.push(newInnings(2, find(teams, inn.bowling), find(teams, inn.batting), inn.runs + 1));
    } else {
      s.complete = true;
      const first = s.innings[0]!;
      const wk = 10 - inn.wickets;
      const by = first.runs - inn.runs;
      s.result = chased ? `${find(teams, inn.batting).name} won by ${wk} wicket${wk === 1 ? '' : 's'}`
        : by === 0 ? 'Match tied'
        : `${find(teams, inn.bowling).name} won by ${by} run${by === 1 ? '' : 's'}`;
    }
  }
  s.seq = prev.seq + 1;
  return s;
}

/** Replay a stored/received ball. Starts a new game when the demo loops round. */
export function applyBall(state: MatchState, ball: Ball, teams: Team[]): MatchState {
  const base = ball.game !== state.game
    ? newGame(state.matchId, teams, ball.game, ball.battingTeam, ball.seq - 1)
    : state;
  return { ...applyDelivery(base, ball, teams), seq: ball.seq };
}

// ---------- predictions ----------

export const BUCKETS = ['0-5', '6-10', '11+'] as const;
export type Bucket = (typeof BUCKETS)[number];
export const bucketOf = (runs: number): Bucket => (runs <= 5 ? '0-5' : runs <= 10 ? '6-10' : '11+');

/** 10 for the right bucket, 3 for the one next to it, otherwise 0. */
export function pointsFor(predicted: Bucket, runs: number): number {
  const gap = Math.abs(BUCKETS.indexOf(predicted) - BUCKETS.indexOf(bucketOf(runs)));
  return gap === 0 ? 10 : gap === 1 ? 3 : 0;
}

/** The next over that has not started yet: the one fans may predict. */
export function nextOver(s: MatchState): { game: number; innings: number; over: number } {
  if (s.complete) return { game: s.game + 1, innings: 1, over: 1 };
  const inn = currentInnings(s);
  const over = inn.overs.length + 1;
  if (over <= MAX_OVERS) return { game: s.game, innings: inn.number, over };
  // Last over of an innings: next is over 1 of the chase, or of the next game in the loop.
  return inn.number === 1 ? { game: s.game, innings: 2, over: 1 } : { game: s.game + 1, innings: 1, over: 1 };
}
