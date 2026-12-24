import { type Ball, symbol } from '../../../shared/cricket.ts';
import type { Summary } from '../api.ts';
import { symbolClass } from './Scoreboard.tsx';

export function Feed({ balls, summaries }: { balls: Ball[]; summaries: Summary[] }) {
  if (!balls.length) return <p className="empty">No ball has been bowled yet. The feed starts with the first delivery.</p>;
  return (
    <>
      {summaries.toSorted((a, b) => b.innings - a.innings).map((s) => (
        <article key={s.innings} className="summary">
          <h3>{s.batting} innings summary</h3>
          <p>{s.headline}</p>
          <ul>{s.highlights.map((h) => <li key={h}>{h}</li>)}</ul>
          {s.source === 'ai' && <p className="by">Written by AI from the scorecard</p>}
        </article>
      ))}
      <ol className="feed" aria-label="Ball by ball, newest first">
        {balls.toReversed().map((b) => (
          <li key={b.seq} className={b.wicket ? 'wicket' : undefined}>
            <span className="label">{b.label}</span>
            <span className={symbolClass(symbol(b))}>{symbol(b)}</span>
            <div>
              <p>{b.commentary}{b.commentarySource === 'ai' && <span className="ai" title="Written by AI from this ball's data">AI</span>}</p>
              {b.overComplete && <p className="end">{b.inningsComplete ? 'End of innings' : `End of over ${b.over}`}: {b.battingTeam} {b.score.runs}/{b.score.wickets}, run rate {b.score.runRate.toFixed(2)}{b.result ? `. ${b.result}` : ''}</p>}
            </div>
          </li>
        ))}
      </ol>
    </>
  );
}
