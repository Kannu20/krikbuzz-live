import { type FormEvent, useRef, useState } from 'react';
import { api, errorText } from '../api.ts';

interface Turn { q: string; a?: string; answered?: boolean; seq?: number; error?: string }
const IDEAS = ['Who is the top scorer?', 'What does the chase need?', 'Best bowler so far?', 'What happened in the last over?'];
const Recognition = (window as any).SpeechRecognition ?? (window as any).webkitSpeechRecognition;

export function Ask({ matchId }: { matchId: string }) {
  const [turns, setTurns] = useState<Turn[]>([]);
  const [text, setText] = useState('');
  const [listening, setListening] = useState(false);
  const [voiceError, setVoiceError] = useState('');
  const mic = useRef<any>(null);

  async function ask(q: string, aloud = false) {
    if (!q.trim()) return;
    setText('');
    setTurns((t) => [{ q }, ...t]);
    const finish = (r: Partial<Turn>) => setTurns((t) => t.map((x) => (x.q === q && !x.a && !x.error ? { ...x, ...r } : x)));
    try {
      const r = await api<{ answer: string; answered: boolean; asOfSeq: number }>(`/matches/${matchId}/ask`, { method: 'POST', body: { question: q } });
      finish({ a: r.answer, answered: r.answered, seq: r.asOfSeq });
      // Asked by voice, so answer by voice.
      if (aloud && 'speechSynthesis' in window) { speechSynthesis.cancel(); speechSynthesis.speak(Object.assign(new SpeechSynthesisUtterance(r.answer), { lang: 'en-IN' })); }
    } catch (e) { finish({ error: errorText(e) }); }
  }

  function listen() {
    if (listening) return mic.current?.stop();
    const r = mic.current = new Recognition();
    r.lang = 'en-IN';
    r.onresult = (e: any) => void ask(e.results[0][0].transcript, true);
    r.onerror = (e: any) => setVoiceError(e.error === 'not-allowed' ? 'Allow the microphone in your browser settings to ask by voice.' : 'That was not heard clearly. Try again or type it.');
    r.onend = () => setListening(false);
    setVoiceError('');
    setListening(true);
    r.start();
  }

  return (
    <div className="ask">
      <form onSubmit={(e: FormEvent) => { e.preventDefault(); void ask(text); }}>
        <label className="sr" htmlFor="ask-text">Your question</label>
        <input id="ask-text" value={text} onChange={(e) => setText(e.target.value)} maxLength={300} autoComplete="off" placeholder="Ask about this match" />
        {Recognition && <button type="button" className="secondary" aria-pressed={listening} onClick={listen}>{listening ? 'Stop' : 'Speak'}</button>}
        <button className="primary">Ask</button>
      </form>
      <p className="error" role="alert">{voiceError}</p>
      <div className="ideas">{IDEAS.map((q) => <button key={q} className="secondary" onClick={() => void ask(q)}>{q}</button>)}</div>
      <ol className="answers" aria-live="polite" aria-label="Answers">
        {turns.map((t, i) => (
          <li key={turns.length - i}>
            <p className="q">{t.q}</p>
            <p className={t.error ? 'error' : t.answered === false ? 'refused' : undefined}>{t.a ?? t.error ?? 'Checking the scorecard…'}</p>
          </li>
        ))}
      </ol>
      <p className="note">Every number comes from the stored scorecard. Questions it can't answer are declined.</p>
    </div>
  );
}
