import { useState } from 'react';
import { api, errorText } from '../api.ts';

const OUTCOMES = [['0', 'Dot'], ['1', '1'], ['2', '2'], ['3', '3'], ['4', 'Four'], ['6', 'Six'], ['W', 'Wicket'], ['WD', 'Wide'], ['NB', 'No-ball'], ['LB', 'Leg bye']] as const;

/** Shown to admins only. The server checks the role again on every request. */
export function Admin({ matchId }: { matchId: string }) {
  const [error, setError] = useState('');
  const bowl = (body: object) => { setError(''); api(`/matches/${matchId}/simulate`, { method: 'POST', body }).catch((e) => setError(errorText(e))); };
  return (
    <section className="admin" aria-label="Admin controls">
      <h3>Bowl the next ball</h3>
      <div className="ideas">
        <button className="primary" onClick={() => bowl({})}>Random ball</button>
        {OUTCOMES.map(([outcome, label]) => <button key={outcome} className="secondary" onClick={() => bowl({ outcome })}>{label}</button>)}
      </div>
      <p className="error" role="alert">{error}</p>
    </section>
  );
}
