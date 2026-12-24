import { type FormEvent, useEffect, useRef, useState } from 'react';
import { type User, api, errorText, store } from '../api.ts';

export function AuthDialog({ onClose, onDone }: { onClose: () => void; onDone: (u: User) => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [mode, setMode] = useState<'login' | 'signup'>('login');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => { dialog.current?.showModal(); }, []); // native dialog: traps focus, Esc closes

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const body = Object.fromEntries(new FormData(e.currentTarget));
    setBusy(true);
    setError('');
    try {
      const { token, user } = await api<{ token: string; user: User }>(`/auth/${mode}`, { method: 'POST', body });
      store.set('token', token);
      store.set('user', user);
      onDone(user);
    } catch (err) { setError(errorText(err)); setBusy(false); }
  }

  const verb = mode === 'login' ? 'Log in' : 'Sign up';
  return (
    <dialog ref={dialog} onClose={onClose} aria-labelledby="auth-title">
      <form onSubmit={submit}>
        <h2 id="auth-title">{verb}</h2>
        <p>Join in to predict overs and chat with other fans.</p>
        {mode === 'signup' && <label>Name<input name="name" required maxLength={40} autoComplete="nickname" /></label>}
        <label>Email<input name="email" type="email" required autoComplete="email" /></label>
        <label>Password<input name="password" type="password" required minLength={6} maxLength={128} autoComplete={mode === 'login' ? 'current-password' : 'new-password'} /></label>
        <p className="error" role="alert">{error}</p>
        <button className="primary" disabled={busy}>{busy ? 'One moment' : verb}</button>
        <button type="button" className="quiet" onClick={() => { setMode(mode === 'login' ? 'signup' : 'login'); setError(''); }}>{mode === 'login' ? 'New here? Sign up' : 'Have an account? Log in'}</button>
        <button type="button" className="quiet" onClick={() => dialog.current?.close()}>Cancel</button>
      </form>
    </dialog>
  );
}
