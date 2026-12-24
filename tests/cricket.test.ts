import { describe, expect, it } from 'vitest';
import { type Delivery, type MatchState, applyBall, applyDelivery, bucketOf, currentInnings, extrasTotal, newGame, nextOver, oversText, pointsFor, ratePerOver } from '../shared/cricket.ts';
import { JAI, MUM } from '../shared/teams.ts';
import { nextDelivery, readyState } from '../server/simulator.ts';
import { seededRng } from './helpers.ts';

const teams = [JAI, MUM];
const start = () => newGame('t', teams, 1, 'JAI');
const d = (over: Partial<Delivery> = {}): Delivery => ({
  bowler: MUM.bowlers[0]!, batRuns: 0, extras: 0, extraType: null, wicket: null, length: 'full', shot: 'driven', zone: null, ...over,
});
const play = (s: MatchState, ...ds: Partial<Delivery>[]) => ds.reduce((acc, x) => applyDelivery(acc, d(x), teams), s);
const [A, B, C] = JAI.players as [string, string, string];

describe('scoring rules', () => {
  it('counts only legal balls in the over', () => {
    const i = currentInnings(play(start(), { extras: 1, extraType: 'wide' }, { extras: 1, extraType: 'noball' }, { batRuns: 1 }));
    expect(i.runs).toBe(3);
    expect(oversText(i.legalBalls)).toBe('0.1');
  });
  it('works out run rate from balls, not from the "4.3" text', () => {
    expect(ratePerOver(45, 27)).toBe(10); // 4.3 overs = 4.5, so 10.00 and not 10.47
    expect(ratePerOver(0, 0)).toBe(0);
  });
  it('swaps strike on odd runs and at the end of an over', () => {
    expect(currentInnings(play(start(), { batRuns: 1 })).striker).toBe(B);
    expect(currentInnings(play(start(), { batRuns: 2 })).striker).toBe(A);
    expect(currentInnings(play(start(), {}, {}, {}, {}, {}, {})).striker).toBe(B);
    expect(currentInnings(play(start(), {}, {}, {}, {}, {}, { batRuns: 1 })).striker).toBe(A);
  });
  it('charges wides to the bowler but not to the batter', () => {
    const i = currentInnings(play(start(), { extras: 1, extraType: 'wide' }));
    expect(i.bowlers[0]).toMatchObject({ runs: 1, legalBalls: 0 });
    expect(i.batters[0]).toMatchObject({ runs: 0, balls: 0 });
  });
  it('does not charge leg byes to the bowler', () => {
    const i = currentInnings(play(start(), { extras: 1, extraType: 'legbye' }));
    expect(i.bowlers[0]!.runs).toBe(0);
    expect(i.runs).toBe(1);
  });
  it('credits the bowler for a catch but not for a run-out', () => {
    const caught = currentInnings(play(start(), { wicket: { kind: 'caught', player: A, fielder: MUM.players[0]! } }));
    expect(caught.bowlers[0]!.wickets).toBe(1);
    expect(caught.striker).toBe(C);
    const runOut = currentInnings(play(start(), { wicket: { kind: 'run out', player: B, fielder: MUM.players[0]! } }));
    expect(runOut.bowlers[0]!.wickets).toBe(0);
    expect([runOut.striker, runOut.nonStriker]).toEqual([A, C]);
  });
  it('keeps the free hit through a wide', () => {
    const s = play(start(), { extras: 1, extraType: 'noball' }, { extras: 1, extraType: 'wide' });
    expect(currentInnings(s).freeHit).toBe(true);
    expect(currentInnings(play(s, {})).freeHit).toBe(false);
  });
  it('never mutates the state it was given', () => {
    const s = start();
    play(s, { batRuns: 4 });
    expect(s).toEqual(start());
  });
});

describe('whole matches, simulated', () => {
  it('30 matches obey every invariant', () => {
    const rng = seededRng(1);
    let s = start();
    for (let g = 0; g < 30; g++) {
      s = readyState(s, teams);
      let deliveries = 0;
      let sum = 0;
      while (!s.complete) {
        const delivery = nextDelivery(s, teams, rng);
        sum += delivery.batRuns + delivery.extras;
        s = applyDelivery(s, delivery, teams);
        expect(++deliveries).toBeLessThan(400);
      }
      expect(s.innings.reduce((n, i) => n + i.runs, 0)).toBe(sum);
      for (const i of s.innings) {
        expect(i.batters.reduce((n, b) => n + b.runs, 0) + extrasTotal(i)).toBe(i.runs);
        expect(i.overs.reduce((n, o) => n + o.runs, 0)).toBe(i.runs);
        expect(i.bowlers.reduce((n, b) => n + b.legalBalls, 0)).toBe(i.legalBalls);
        expect(i.fallOfWickets).toHaveLength(i.wickets);
        expect(i.legalBalls).toBeLessThanOrEqual(120);
        for (const b of i.bowlers) expect(b.legalBalls).toBeLessThanOrEqual(24);
        i.overs.forEach((o, n) => n && expect(o.bowler).not.toBe(i.overs[n - 1]!.bowler));
      }
      const [one, two] = s.innings as [typeof s.innings[0], typeof s.innings[0]];
      if (two.runs > one.runs) expect(s.result).toMatch(/wicket/);
      else if (two.runs === one.runs) expect(s.result).toBe('Match tied');
      else expect(s.result).toMatch(/by \d+ run/);
    }
    expect(s.game).toBe(30);
  });
});

describe('predictions', () => {
  it('scores 10 for the bucket, 3 for the one next to it', () => {
    expect([0, 5, 6, 10, 11, 36].map(bucketOf)).toEqual(['0-5', '0-5', '6-10', '6-10', '11+', '11+']);
    expect([pointsFor('0-5', 5), pointsFor('0-5', 6), pointsFor('0-5', 11)]).toEqual([10, 3, 0]);
    expect([pointsFor('6-10', 0), pointsFor('6-10', 30)]).toEqual([3, 3]);
  });
  it('an over counts as started from its first delivery, even a wide', () => {
    expect(nextOver(start())).toEqual({ game: 1, innings: 1, over: 1 });
    expect(nextOver(play(start(), { extras: 1, extraType: 'wide' }))).toEqual({ game: 1, innings: 1, over: 2 });
  });
});

it('a client that starts late in one game follows into the next', () => {
  const s = applyBall({ ...start(), game: 4, seq: 900 }, { ...d({ batRuns: 4 }), game: 5, seq: 901, battingTeam: 'MUM', bowler: JAI.bowlers[0] } as any, teams);
  expect(s).toMatchObject({ game: 5, seq: 901 });
  expect(currentInnings(s)).toMatchObject({ batting: 'MUM', runs: 4 });
});
