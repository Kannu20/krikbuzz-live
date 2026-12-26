import { useCallback, useEffect, useState } from 'react';
import { BUCKETS, nextOver } from '../../../shared/cricket.ts';
import { type Leader, type MatchInfo, type Prediction, type User, api, errorText } from '../api.ts';

interface Props { match: MatchInfo; user: User | null; onNeedLogin: () => void; scoredOvers: number }

export function Predict({ match, user, onNeedLogin, scoredOvers }: Props) {
  const next = nextOver(match.state);
  const [mine, setMine] = useState<Prediction[]>([]);
  const [leaders, setLeaders] = useState<Leader[] | null>(null);
  const [error, setError] = useState('');
  const [boardError, setBoardError] = useState('');
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(async () => {
    try {
      const [board, own] = await Promise.all([
        api<{ leaderboard: Leader[] }>(`/matches/${match.id}/leaderboard`),
        user ? api<{ predictions: Prediction[] }>(`/matches/${match.id}/predictions/me`) : { predictions: [] },
      ]);
      setBoardError('');
      setLeaders(board.leaderboard);
      setMine(own.predictions);
    } catch (e) { setBoardError(errorText(e)); }
  }, [match.id, user]);
  useEffect(() => { void refresh(); }, [refresh, scoredOvers]);

  const isNext = (p: Prediction) => p.game === next.game && p.innings === next.innings && p.over === next.over;
  const picked = mine.find(isNext);

  async function predict(bucket: string) {
    if (!user) return onNeedLogin();
    setBusy(true);
    setError('');
    try {
      const { prediction } = await api<{ prediction: Prediction }>(`/matches/${match.id}/predictions`, { method: 'POST', body: { innings: next.innings, over: next.over, bucket } });
      setMine((m) => [prediction, ...m]);
    } catch (e) { setError(errorText(e)); }
    setBusy(false);
  }

  return (
    <>
      <div className="predict">
        <h3>How many runs in over {next.over}?</h3>
        <p>{picked ? `You said ${picked.bucket}. Points arrive when the over ends.` : 'Closes when the first ball of the over is bowled.'}</p>
        <div className="buckets" role="group" aria-label={`Runs in over ${next.over}`}>
          {BUCKETS.map((b) => <button key={b} disabled={busy || !!picked} aria-pressed={picked?.bucket === b} onClick={() => predict(b)}>{b}</button>)}
        </div>
        <p className="error" role="alert">{error}</p>
        <p className="note">10 points for the right range, 3 for the one next to it.</p>
      </div>

      {mine.some((p) => !isNext(p)) && (
        <>
          <h3>Your predictions</h3>
          <ul className="history">
            {mine.filter((p) => !isNext(p)).slice(0, 5).map((p) => (
              <li key={`${p.game}-${p.innings}-${p.over}`}>
                <span>Over {p.over}, innings {p.innings}: you said {p.bucket}</span>
                <strong>{p.status === 'open' ? 'In play' : p.status === 'void' ? 'Not bowled' : `${p.runs} runs, +${p.points}`}</strong>
              </li>
            ))}
          </ul>
        </>
      )}

      <h3>Leaderboard</h3>
      {boardError && <p role="alert">{boardError} <button onClick={() => void refresh()}>Retry leaderboard</button></p>}
      {!leaders ? <div className="skeleton row-size" />
        : !leaders.length ? <p className="empty">Nobody has points yet. Predict the next over and take the lead.</p>
        : (
          <table className="leaders">
            <thead><tr><th scope="col">Rank</th><th scope="col">Fan</th><th scope="col">Exact</th><th scope="col">Points</th></tr></thead>
            <tbody>{leaders.map((l) => (
              <tr key={l.userId} className={l.userId === user?.id ? 'me' : undefined}><td>{l.rank}</td><th scope="row">{l.name}{l.userId === user?.id && ' (you)'}</th><td>{l.exact} of {l.predictions}</td><td><strong>{l.points}</strong></td></tr>
            ))}</tbody>
          </table>
        )}
    </>
  );
}
