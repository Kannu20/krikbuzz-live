import { type FormEvent, useEffect, useRef, useState } from 'react';
import { type ChatMessage, type User, api, errorText } from '../api.ts';

interface Props { matchId: string; messages: ChatMessage[]; user: User | null; onNeedLogin: () => void }

export function Chat({ matchId, messages, user, onNeedLogin }: Props) {
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const list = useRef<HTMLOListElement>(null);
  const atEnd = useRef(true);

  // Follow new messages only if the fan is already at the bottom, so reading back is not interrupted.
  useEffect(() => { if (atEnd.current) list.current?.scrollTo(0, list.current.scrollHeight); }, [messages]);

  async function send(e: FormEvent) {
    e.preventDefault();
    if (!user) return onNeedLogin();
    if (!text.trim() || busy) return;
    setBusy(true);
    setError('');
    try {
      await api(`/matches/${matchId}/chat`, { method: 'POST', body: { text } });
      setText('');
      atEnd.current = true;
    } catch (err) { setError(errorText(err)); }
    setBusy(false);
  }

  return (
    <div className="chat">
      <ol ref={list} aria-label="Fan chat" aria-live="polite" tabIndex={0}
        onScroll={(e) => { const el = e.currentTarget; atEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40; }}>
        {!messages.length && <li className="empty">No messages yet. Say something about that last ball.</li>}
        {messages.map((m) => <li key={m.id} className={m.userId === user?.id ? 'mine' : undefined}><strong>{m.name}</strong> <span>{m.text}</span></li>)}
      </ol>
      <form onSubmit={send}>
        <label className="sr" htmlFor="chat-text">Message</label>
        <input id="chat-text" value={text} onChange={(e) => setText(e.target.value)} maxLength={280} autoComplete="off" placeholder={user ? 'Message other fans' : 'Log in to chat'} />
        <button className="primary" disabled={busy}>{busy ? 'Sending' : 'Send'}</button>
      </form>
      <p className="error" role="alert">{error}</p>
    </div>
  );
}
