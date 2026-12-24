import {
  type Innings, type MatchState, type Team, BALLS_PER_INNINGS, currentInnings, extrasTotal, oversText, ratePerOver, strikeRate,
} from '../../shared/cricket.ts';

/**
 * Every question "Ask the match" can answer. Each tool reads the stored scorecard and
 * writes the sentence itself. The AI only chooses WHICH tool to run, so no number in an
 * answer was ever written by a model.
 */
export interface ToolArgs { player?: string; innings?: number; over?: number }
interface Ctx { s: MatchState; teams: Team[]; inn: Innings; args: ToolArgs }
interface Tool { about: string; needs?: 'player' | 'over'; run: (c: Ctx) => string }

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const scoreText = (i: Innings) => `${i.runs}/${i.wickets} in ${oversText(i.legalBalls)} overs`;
const list = (xs: string[]) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`);
const team = (c: Ctx, short: string) => c.teams.find((t) => t.short === short)!.name;
/** Innings to look at: the one asked about, otherwise the whole match. */
const scope = (c: Ctx) => (c.args.innings ? c.s.innings.filter((i) => i.number === c.args.innings) : c.s.innings);
/** Everyone tied on the best value, so a tie is never hidden. */
function leaders<T>(xs: T[], value: (x: T) => number): T[] {
  const best = Math.max(...xs.map(value));
  return xs.filter((x) => value(x) === best);
}
const batters = (c: Ctx) => scope(c).flatMap((i) => i.batters);
const bowlers = (c: Ctx) => scope(c).flatMap((i) => i.bowlers);

export const TOOLS: Record<string, Tool> = {
  score: {
    about: 'current score, or the score of one innings',
    run: (c) => scope(c).map((i) => `${team(c, i.batting)} ${i.complete ? 'finished on' : 'are'} ${scoreText(i)}.`).join(' '),
  },
  top_scorer: {
    about: 'who has the most runs in this match',
    run: (c) => {
      const top = leaders(batters(c), (b) => b.runs);
      if (!top[0]?.runs) return 'Nobody has scored a run yet.';
      if (top.length > 1) return `${list(top.map((b) => b.name))} are level as top scorers with ${top[0].runs} each.`;
      return `${top[0].name} is the top scorer with ${top[0].runs} off ${plural(top[0].balls, 'ball')}.`;
    },
  },
  top_wicket_taker: {
    about: 'which bowler has the most wickets',
    run: (c) => {
      const best = leaders(bowlers(c), (b) => b.wickets);
      if (!best[0]?.wickets) return 'No bowler has taken a wicket yet.';
      if (best.length > 1) return `${list(best.map((b) => `${b.name} (${b.wickets}/${b.runs})`))} lead with ${plural(best[0].wickets, 'wicket')} each.`;
      return `${best[0].name} leads with ${plural(best[0].wickets, 'wicket')} for ${best[0].runs} runs in ${oversText(best[0].legalBalls)} overs.`;
    },
  },
  player: {
    about: "one named player's batting and bowling in this match", needs: 'player',
    run: (c) => {
      const name = c.args.player!;
      const bat = c.s.innings.flatMap((i) => i.batters).find((b) => b.name === name);
      const bowl = c.s.innings.flatMap((i) => i.bowlers).find((b) => b.name === name);
      const parts: string[] = [];
      if (bat) parts.push(`${name} has ${bat.runs} off ${plural(bat.balls, 'ball')} (${plural(bat.fours, 'four')}, ${plural(bat.sixes, 'six', 'sixes')}, strike rate ${strikeRate(bat.runs, bat.balls)}), ${bat.out ? `out: ${bat.howOut}` : 'not out'}.`);
      if (bowl) parts.push(`${bat ? 'With the ball' : name}: ${bowl.wickets}/${bowl.runs} in ${oversText(bowl.legalBalls)} overs, economy ${ratePerOver(bowl.runs, bowl.legalBalls)}.`);
      return parts.join(' ') || `${name} has not batted or bowled yet in this match.`;
    },
  },
  at_the_crease: {
    about: 'who is batting now, and the current bowler',
    run: ({ s, inn }) => {
      if (s.complete) return `The match is over. ${s.result}.`;
      const line = (n: string) => { const b = inn.batters.find((x) => x.name === n)!; return `${n} ${b.runs} (${b.balls})`; };
      return `${line(inn.striker)} is on strike with ${line(inn.nonStriker)}.${inn.bowler ? ` ${inn.bowler} is the bowler.` : ''}`;
    },
  },
  run_rate: {
    about: 'current run rate',
    run: (c) => scope(c).filter((i) => i.legalBalls).map((i) => `${team(c, i.batting)} ${i.complete ? 'scored' : 'are scoring'} at ${ratePerOver(i.runs, i.legalBalls)} runs an over.`).join(' ') || 'No legal ball has been bowled yet.',
  },
  chase: {
    about: 'target, runs needed, balls left, required run rate, who is ahead',
    run: (c) => {
      if (c.s.complete) return `The match is over. ${c.s.result}.`;
      const i = c.inn;
      if (i.target === null) return `There is no target yet: ${team(c, i.batting)} are batting first and are ${scoreText(i)}.`;
      const [need, left] = [i.target - i.runs, BALLS_PER_INNINGS - i.legalBalls];
      return `${team(c, i.batting)} need ${plural(need, 'run')} from ${plural(left, 'ball')} to reach the target of ${i.target}. Required rate: ${ratePerOver(need, left)}.`;
    },
  },
  partnership: {
    about: 'current batting partnership',
    run: ({ s, inn }) => s.complete ? `The match is over. ${s.result}.`
      : `${inn.striker} and ${inn.nonStriker} have put on ${plural(inn.runs - (inn.fallOfWickets.at(-1)?.runs ?? 0), 'run')} together.`,
  },
  over: {
    about: 'what happened in one numbered over', needs: 'over',
    run: (c) => {
      const found = (c.args.innings ? scope(c) : [c.inn]).flatMap((i) => i.overs.filter((o) => o.over === c.args.over).map((o) => ({ i, o })))[0];
      if (!found) return `Over ${c.args.over} has not been bowled in this innings.`;
      return `Over ${found.o.over} of the ${team(c, found.i.batting)} innings went for ${plural(found.o.runs, 'run')} with ${plural(found.o.wickets, 'wicket')}: ${found.o.balls.join(' ')} (${found.o.bowler}).`;
    },
  },
  recent: {
    about: 'the current over or the last over',
    run: ({ inn }) => {
      const o = inn.overs.at(-1);
      return o ? `${inn.overInProgress ? 'This over' : 'The last over'} (over ${o.over}, ${o.bowler}): ${o.balls.join(' ')}, ${plural(o.runs, 'run')} so far.`.replace(inn.overInProgress ? '' : ' so far', '') : 'The first over has not started yet.';
    },
  },
  biggest_over: {
    about: 'most expensive or highest scoring over',
    run: (c) => {
      const all = scope(c).flatMap((i) => i.overs.map((o) => ({ ...o, batting: i.batting })));
      if (!all.length) return 'No over has been bowled yet.';
      const top = leaders(all, (o) => o.runs);
      return `The biggest ${top.length > 1 ? 'overs' : 'over'}: ${list(top.map((o) => `over ${o.over} of the ${o.batting} innings (${o.bowler})`))}, ${plural(top[0]!.runs, 'run')}${top.length > 1 ? ' each' : ''}.`;
    },
  },
  fall_of_wickets: {
    about: 'how many wickets have fallen, when, and the last wicket',
    run: (c) => scope(c).map((i) => i.fallOfWickets.length
      ? `${team(c, i.batting)} have lost ${plural(i.wickets, 'wicket')}: ${i.fallOfWickets.map((f) => `${f.wicket}-${f.runs} (${f.player}, ${f.label})`).join(', ')}.`
      : `${team(c, i.batting)} have not lost a wicket.`).join(' '),
  },
  boundaries: {
    about: 'number of fours and sixes, and who hit the most sixes',
    run: (c) => {
      const all = batters(c);
      const [fours, sixes] = [all.reduce((n, b) => n + b.fours, 0), all.reduce((n, b) => n + b.sixes, 0)];
      const top = leaders(all, (b) => b.sixes);
      const most = top[0]?.sixes ? ` Most sixes: ${list(top.map((b) => b.name))} with ${top[0].sixes}${top.length > 1 ? ' each' : ''}.` : '';
      return `There have been ${plural(fours, 'four')} and ${plural(sixes, 'six', 'sixes')}${c.args.innings ? ' in that innings' : ' in this match'}.${most}`;
    },
  },
  extras: {
    about: 'extras: wides, no-balls, byes, leg-byes',
    run: (c) => scope(c).map((i) => `${team(c, i.batting)} have received ${plural(extrasTotal(i), 'extra')}: ${plural(i.extras.wides, 'wide run')}, ${plural(i.extras.noBalls, 'no-ball')}, ${plural(i.extras.byes, 'bye')}, ${plural(i.extras.legByes, 'leg bye')}.`).join(' '),
  },
  best_economy: {
    about: 'most economical bowler',
    run: (c) => {
      const all = bowlers(c).filter((b) => b.legalBalls >= 6);
      if (!all.length) return 'No bowler has finished an over yet.';
      const best = leaders(all, (b) => -b.runs / b.legalBalls);
      return `${list(best.map((b) => b.name))} ${best.length > 1 ? 'have' : 'has'} the best economy: ${ratePerOver(best[0]!.runs, best[0]!.legalBalls)} an over (minimum one over).`;
    },
  },
  best_strike_rate: {
    about: 'fastest scorer, highest strike rate',
    run: (c) => {
      const all = batters(c).filter((b) => b.balls >= 10);
      if (!all.length) return 'No batter has faced 10 balls yet.';
      const best = leaders(all, (b) => b.runs / b.balls);
      return `${list(best.map((b) => `${b.name}, ${b.runs} off ${b.balls}`))} at a strike rate of ${strikeRate(best[0]!.runs, best[0]!.balls)} (minimum 10 balls).`;
    },
  },
  result: {
    about: 'who won, whether the match is finished',
    run: (c) => c.s.complete ? `${c.s.result}.` : `The match is still going. ${TOOLS.score!.run({ ...c, args: {} })}`,
  },
  teams: {
    about: 'which teams are playing, who batted first, the squads',
    run: (c) => `${c.teams.map((t) => t.name).join(' v ')}. ${team(c, c.s.innings[0]!.batting)} batted first.`,
  },
};

/** Run one tool with arguments that came from a model or a regex: check everything. Null means "cannot answer". */
export function runTool(name: string, rawArgs: ToolArgs, s: MatchState, teams: Team[]): string | null {
  const tool = Object.hasOwn(TOOLS, name) ? TOOLS[name]! : undefined;
  if (!tool) return null;
  const args: ToolArgs = {};
  if (rawArgs.innings === 1 || rawArgs.innings === 2) args.innings = rawArgs.innings;
  if (Number.isInteger(rawArgs.over)) args.over = rawArgs.over!;
  args.player = teams.flatMap((t) => t.players).find((p) => p === rawArgs.player);
  if (tool.needs && args[tool.needs] === undefined) return null;
  if (args.innings === 2 && s.innings.length < 2) return 'The second innings has not started yet.';
  return tool.run({ s, teams, inn: currentInnings(s), args });
}
