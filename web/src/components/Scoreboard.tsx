import { type Ball, BALLS_PER_INNINGS, currentInnings, oversText, ratePerOver } from '../../../shared/cricket.ts';
import type { MatchInfo } from '../api.ts';

/** One painted tin plate, like a hand-operated ground scoreboard. A new value drops into its slot. */
const Plates = ({ value }: { value: string }) => (
  <span className="plates" aria-hidden="true">
    {[...value].map((c, i) => (c === '.' ? <span key={i} className="point">.</span> : <span key={i} className="plate"><span key={c}>{c}</span></span>))}
  </span>
);

const symbolClass = (s: string) => (s === 'W' ? 'ball w' : s === '4' ? 'ball four' : s === '6' ? 'ball six' : /wd|nb/.test(s) ? 'ball extra' : 'ball');

export function Scoreboard({ match, balls }: { match: MatchInfo; balls: Ball[] }) {
  const s = match.state;
  const inn = currentInnings(s);
  const first = s.innings.length > 1 ? s.innings[0]! : null;
  const name = (short: string) => match.teams.find((t) => t.short === short)!.name;
  const latest = balls.at(-1);
  const over = inn.overs.at(-1);
  const need = inn.target === null ? null : inn.target - inn.runs;
  const left = BALLS_PER_INNINGS - inn.legalBalls;
  const line = (who: string) => inn.batters.find((b) => b.name === who)!;

  // Read out only the moments that matter. Every ball would talk over the listener.
  const big = latest && (latest.wicket || latest.batRuns >= 4 || latest.overComplete);
  const spoken = big ? `${latest.commentary} ${latest.battingTeam} ${latest.score.runs} for ${latest.score.wickets}.` : '';

  return (
    <section className="board" aria-label="Scoreboard">
      <h2>{name(inn.batting)}</h2>
      <p className="sr">{inn.runs} for {inn.wickets} after {oversText(inn.legalBalls)} overs</p>
      <div className="figures">
        <div><Plates value={String(inn.runs).padStart(3, ' ')} /><span className="cap">Total</span></div>
        <div><Plates value={String(inn.wickets)} /><span className="cap">Wickets</span></div>
        <div><Plates value={oversText(inn.legalBalls)} /><span className="cap">Overs</span></div>
      </div>
      <p className="chase">
        {s.complete ? s.result
          : need !== null ? `Need ${need} from ${left} ball${left === 1 ? '' : 's'}, at ${ratePerOver(need, left)} an over`
          : s.seq === 0 ? 'Waiting for the first ball'
          : `Run rate ${ratePerOver(inn.runs, inn.legalBalls).toFixed(2)}`}
        {first && !s.complete && <span> Target {inn.target}, run rate {ratePerOver(inn.runs, inn.legalBalls).toFixed(2)}</span>}
      </p>
      {!s.complete && (
        <dl className="middle">
          {[inn.striker, inn.nonStriker].map((who, i) => (
            <div key={i}><dt>{who}{i === 0 && <span className="strike" title="On strike"><span className="sr"> on strike</span></span>}</dt><dd>{line(who).runs} <small>({line(who).balls})</small></dd></div>
          ))}
          {inn.bowler && (() => {
            const b = inn.bowlers.find((x) => x.name === inn.bowler)!;
            return <div className="bowler"><dt>{b.name}, bowling</dt><dd>{b.wickets}/{b.runs} <small>({oversText(b.legalBalls)})</small></dd></div>;
          })()}
        </dl>
      )}
      {over && (
        <div className="over">
          <span>Over {over.over}</span>
          <ol aria-label={`Over ${over.over} so far`}>{over.balls.map((b, i) => <li key={i} className={symbolClass(b)}>{b}</li>)}</ol>
        </div>
      )}
      <p className="sr" aria-live="polite">{spoken}</p>
    </section>
  );
}

export function CompactScore({ match }: { match: MatchInfo }) {
  const inn = currentInnings(match.state);
  return (
    <p className="compact">
      <strong>{inn.batting} {inn.runs}/{inn.wickets}</strong> <span>{oversText(inn.legalBalls)} overs</span>
      {match.state.complete ? <span>{match.state.result}</span> : inn.target !== null && <span>Need {inn.target - inn.runs}</span>}
    </p>
  );
}
export { symbolClass };
