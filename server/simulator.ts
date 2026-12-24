import { type Delivery, type ExtraType, type MatchState, type Team, type WicketKind, currentInnings, newGame, MAX_OVERS } from '../shared/cricket.ts';

export type Rng = () => number;
export const OUTCOMES = ['0', '1', '2', '3', '4', '6', 'W', 'WD', 'NB', 'LB'] as const;
export type Outcome = (typeof OUTCOMES)[number];

const pick = <T>(rng: Rng, xs: readonly T[]): T => xs[Math.floor(rng() * xs.length)]!;

function weighted(rng: Rng, weights: [Outcome, number][]): Outcome {
  let r = rng() * weights.reduce((sum, [, w]) => sum + w, 0);
  for (const [o, w] of weights) if ((r -= w) < 0) return o;
  return '0';
}

/** Rough T20 shape: attacking powerplay, quieter middle, wild finish. */
function chooseOutcome(rng: Rng, over: number): Outcome {
  const death = over > 16;
  const powerplay = over <= 6;
  return weighted(rng, [
    ['0', death ? 25 : powerplay ? 37 : 32], ['1', death ? 33 : powerplay ? 28 : 40],
    ['2', 7], ['3', 0.6],
    ['4', death ? 14 : powerplay ? 15 : 9], ['6', death ? 10 : powerplay ? 5 : 5],
    ['W', death ? 8 : 4.6], ['WD', 3.6], ['NB', 0.6], ['LB', 1.4],
  ]);
}

/** Nobody bowls two overs in a row or more than four. Most overs left goes first, so we never run out. */
function chooseBowler(rng: Rng, s: MatchState, team: Team): string {
  const inn = currentInnings(s);
  const left = (name: string) => MAX_OVERS / 5 - inn.overs.filter((o) => o.bowler === name).length;
  const eligible = team.bowlers.filter((b) => b !== inn.lastOverBowler && left(b) > 0);
  const most = Math.max(...eligible.map(left));
  return pick(rng, eligible.filter((b) => left(b) === most));
}

const LENGTHS = ['full', 'good length', 'short', 'yorker length', 'back of a length'];
export const ZONES = ['long-on', 'long-off', 'deep midwicket', 'extra cover', 'point', 'third man', 'fine leg', 'square leg'];
const SHOTS: Record<string, string[]> = {
  '0': ['defended', 'left alone', 'mistimed'],
  run: ['pushed', 'worked away', 'clipped', 'tapped'],
  '4': ['driven', 'cut', 'swept', 'pulled'],
  '6': ['lofted', 'slogged', 'pulled'],
};

/** Decide what happens on the next ball. The only random part of the system. */
export function nextDelivery(s: MatchState, teams: Team[], rng: Rng, force?: Outcome): Delivery {
  const inn = currentInnings(s);
  const fielding = teams.find((t) => t.short === inn.bowling)!;
  const bowler = inn.overInProgress ? inn.bowler! : chooseBowler(rng, s, fielding);
  const outcome = force ?? chooseOutcome(rng, Math.floor(inn.legalBalls / 6) + 1);
  const base: Delivery = {
    bowler, batRuns: 0, extras: 0, extraType: null, wicket: null,
    length: pick(rng, LENGTHS), shot: pick(rng, SHOTS['0']!), zone: null,
  };
  const extra = (extraType: ExtraType, shot: string): Delivery => ({ ...base, extras: 1, extraType, shot });

  switch (outcome) {
    case '0': return base;
    case 'WD': return extra('wide', 'left alone');
    case 'NB': return extra('noball', 'defended');
    case 'LB': return extra('legbye', 'missed');
    case 'W': {
      // On a free hit the only way out here is a run-out.
      const kind: WicketKind = inn.freeHit ? 'run out'
        : pick(rng, ['caught', 'caught', 'caught', 'caught', 'bowled', 'bowled', 'lbw', 'stumped', 'run out'] as const);
      const keeper = fielding.players[4]!;
      const fielder = kind === 'stumped' ? keeper
        : kind === 'caught' || kind === 'run out' ? pick(rng, fielding.players) : null;
      const player = kind === 'run out' && rng() < 0.5 ? inn.nonStriker : inn.striker;
      const shot = kind === 'caught' ? 'mistimed' : kind === 'run out' ? 'pushed' : 'missed';
      return { ...base, shot, zone: kind === 'caught' ? pick(rng, ZONES) : null, wicket: { kind, player, fielder } };
    }
    default: {
      const batRuns = Number(outcome);
      return { ...base, batRuns, shot: pick(rng, SHOTS[outcome] ?? SHOTS.run!), zone: pick(rng, ZONES) };
    }
  }
}

/** The state to bowl into: the same match, or a fresh game (sides swapped) once one ends. */
export function readyState(s: MatchState, teams: Team[]): MatchState {
  if (!s.complete) return s;
  return newGame(s.matchId, teams, s.game + 1, s.innings[0]!.bowling, s.seq);
}
