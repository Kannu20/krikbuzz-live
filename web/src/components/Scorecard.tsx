import { type MatchState, type Team, extrasTotal, oversText, ratePerOver, strikeRate } from '../../../shared/cricket.ts';

export function Scorecard({ state, teams }: { state: MatchState; teams: Team[] }) {
  return (
    <>
      {state.result && <p className="result">{state.result}</p>}
      {state.innings.toReversed().map((i) => {
        const team = teams.find((t) => t.short === i.batting)!;
        const waiting = team.players.slice(i.batters.length);
        return (
          <article key={i.number} className="card">
            <h3><span>{team.name}</span> <span>{i.runs}/{i.wickets} <small>({oversText(i.legalBalls)})</small></span></h3>
            <table>
              <thead><tr><th scope="col">Batter</th><th scope="col"><abbr title="Runs">R</abbr></th><th scope="col"><abbr title="Balls">B</abbr></th><th scope="col"><abbr title="Fours">4s</abbr></th><th scope="col"><abbr title="Sixes">6s</abbr></th><th scope="col"><abbr title="Strike rate">SR</abbr></th></tr></thead>
              <tbody>{i.batters.map((b) => (
                <tr key={b.name}><th scope="row">{b.name}<small>{b.howOut}</small></th><td><strong>{b.runs}</strong></td><td>{b.balls}</td><td>{b.fours}</td><td>{b.sixes}</td><td>{strikeRate(b.runs, b.balls).toFixed(1)}</td></tr>
              ))}</tbody>
            </table>
            <p className="note">Extras {extrasTotal(i)}: wides {i.extras.wides}, no-balls {i.extras.noBalls}, byes {i.extras.byes}, leg byes {i.extras.legByes}. Run rate {ratePerOver(i.runs, i.legalBalls).toFixed(2)}.</p>
            {!i.complete && waiting.length > 0 && <p className="note">Yet to bat: {waiting.join(', ')}</p>}
            {i.bowlers.length > 0 && (
              <table>
                <thead><tr><th scope="col">Bowler</th><th scope="col"><abbr title="Overs">O</abbr></th><th scope="col"><abbr title="Maidens">M</abbr></th><th scope="col"><abbr title="Runs">R</abbr></th><th scope="col"><abbr title="Wickets">W</abbr></th><th scope="col"><abbr title="Economy">Econ</abbr></th></tr></thead>
                <tbody>{i.bowlers.map((b) => (
                  <tr key={b.name}><th scope="row">{b.name}</th><td>{oversText(b.legalBalls)}</td><td>{b.maidens}</td><td>{b.runs}</td><td><strong>{b.wickets}</strong></td><td>{ratePerOver(b.runs, b.legalBalls).toFixed(2)}</td></tr>
                ))}</tbody>
              </table>
            )}
            {i.fallOfWickets.length > 0 && <p className="note">Fall of wickets: {i.fallOfWickets.map((f) => `${f.wicket}-${f.runs} (${f.player}, ${f.label})`).join(', ')}</p>}
          </article>
        );
      })}
    </>
  );
}
