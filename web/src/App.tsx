import { type ReactNode, useEffect, useState } from 'react';
import { type MatchInfo, type User, api, store } from './api.ts';
import { Admin } from './components/Admin.tsx';
import { Ask } from './components/Ask.tsx';
import { AuthDialog } from './components/AuthDialog.tsx';
import { Chat } from './components/Chat.tsx';
import { Feed } from './components/Feed.tsx';
import { Predict } from './components/Predict.tsx';
import { CompactScore, Scoreboard } from './components/Scoreboard.tsx';
import { Scorecard } from './components/Scorecard.tsx';
import { Tabs } from './components/Tabs.tsx';
import { WicketAlerts } from './components/WicketAlerts.tsx';
import { useMatch } from './useMatch.ts';

function useWide() {
  const query = '(min-width: 1000px)';
  const [wide, setWide] = useState(() => matchMedia(query).matches);
  useEffect(() => {
    const m = matchMedia(query);
    const on = () => setWide(m.matches);
    m.addEventListener('change', on);
    return () => m.removeEventListener('change', on);
  }, []);
  return wide;
}

/** The match in the address bar: /#demo or /#exhibition. */
function useMatchId() {
  const read = () => location.hash.slice(1) || 'demo';
  const [id, setId] = useState(read);
  useEffect(() => {
    const on = () => setId(read());
    addEventListener('hashchange', on);
    return () => removeEventListener('hashchange', on);
  }, []);
  return id;
}

export function App() {
  const wide = useWide();
  const matchId = useMatchId();
  const { snap, connection, error, saved, scoredOvers, retry } = useMatch(matchId);
  const [user, setUser] = useState<User | null>(() => store.get<User>('user'));
  const [askLogin, setAskLogin] = useState(false);
  const [matches, setMatches] = useState<MatchInfo[]>([]);
  const [tab, setTab] = useState('live');
  const [side, setSide] = useState('predict');

  useEffect(() => { api<{ matches: MatchInfo[] }>('/matches').then((r) => setMatches(r.matches)).catch(() => {}); }, []);
  const logout = () => { store.remove('token'); store.remove('user'); setUser(null); };
  useEffect(() => { addEventListener('kb:logout', logout); return () => removeEventListener('kb:logout', logout); }, []);

  const header = (
    <header className="top">
      <h1>Krikbuzz Live</h1>
      {matches.length > 1 && (
        <label className="picker">
          <span className="sr">Match</span>
          <select value={matchId} onChange={(e) => { location.hash = e.target.value; }}>
            {matches.map((m) => <option key={m.id} value={m.id}>{m.teams.map((t) => t.short).join(' v ')}{m.mode === 'auto' ? ', live' : ', exhibition'}</option>)}
          </select>
        </label>
      )}
      {user
        ? <button className="quiet" onClick={logout} aria-label={`Log out ${user.name}`}>Log out</button>
        : <button className="quiet" onClick={() => setAskLogin(true)}>Log in</button>}
    </header>
  );

  if (!snap) {
    return (
      <>
        {header}
        <main className="page">
          {error ? (
            <div className="notice" role="alert">
              <h2>The match did not load</h2>
              <p>{error}</p>
              <button className="primary" onClick={() => { if (matchId === 'demo') retry(); else location.hash = 'demo'; }}>{matchId === 'demo' ? 'Try again' : 'Open the live match'}</button>
            </div>
          ) : <Skeleton />}
        </main>
      </>
    );
  }

  const { match, balls, chat, summaries } = snap;
  const needLogin = () => setAskLogin(true);
  const views: Record<string, ReactNode> = {
    live: <Feed balls={balls} summaries={summaries} />,
    card: <Scorecard state={match.state} teams={match.teams} />,
    predict: <Predict key={match.id} match={match} user={user} onNeedLogin={needLogin} scoredOvers={scoredOvers} />,
    chat: <Chat matchId={match.id} messages={chat} user={user} onNeedLogin={needLogin} />,
    ask: <Ask key={match.id} matchId={match.id} />,
  };
  const main = [{ id: 'live', label: 'Live' }, { id: 'card', label: 'Scorecard' }];
  const extra = [{ id: 'predict', label: 'Predict' }, { id: 'chat', label: 'Chat' }, { id: 'ask', label: 'Ask' }];
  const board = <Scoreboard match={match} balls={balls} />;
  const status = (
    <div className="status" role="status">
      {connection !== 'live' && (
        <p className="offline">
          {saved ? 'You are offline. This is the last scorecard saved on this device.' : connection === 'connecting' ? 'Connecting to the live feed…' : 'Connection lost. Reconnecting, and we will fetch every ball you miss.'}
        </p>
      )}
    </div>
  );
  const admin = user?.role === 'admin' && <Admin matchId={match.id} />;

  return (
    <>
      {header}
      {wide ? (
        <main className="page wide">
          <div className="left">
            {status}{board}{admin}
            <Tabs name="Match" tabs={main} value={tab === 'card' ? 'card' : 'live'} onChange={setTab}>{views[tab === 'card' ? 'card' : 'live']}</Tabs>
          </div>
          <aside className="right" aria-label="Fan zone">
            <Tabs name="Fan zone" tabs={extra} value={side} onChange={setSide}>{views[side]}</Tabs>
            <WicketAlerts matchId={match.id} />
          </aside>
        </main>
      ) : (
        <main className="page">
          {status}
          {tab === 'live' ? <>{board}{admin}<WicketAlerts matchId={match.id} /></> : <CompactScore match={match} />}
          <Tabs name="Match" tabs={[...main, ...extra]} value={tab} onChange={setTab} bottom>{views[tab]}</Tabs>
        </main>
      )}
      {askLogin && <AuthDialog onClose={() => setAskLogin(false)} onDone={(u) => { setUser(u); setAskLogin(false); }} />}
    </>
  );
}

const Skeleton = () => (
  <div aria-busy="true">
    <p className="sr" role="status">Loading the match…</p>
    <div className="skeleton board-size" />
    {[0, 1, 2, 3].map((n) => <div key={n} className="skeleton row-size" />)}
  </div>
);
