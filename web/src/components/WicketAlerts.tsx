import { useEffect, useState } from 'react';
import { api, errorText } from '../api.ts';

const supported = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
const toBytes = (key: string) => Uint8Array.from(atob(key.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));

export function WicketAlerts({ matchId }: { matchId: string }) {
  const [on, setOn] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    if (supported) void navigator.serviceWorker.getRegistration().then((r) => r?.pushManager.getSubscription()).then((s) => setOn(!!s));
  }, []);
  if (!supported) return null;

  async function toggle() {
    setError('');
    try {
      const reg = await navigator.serviceWorker.ready;
      const existing = await reg.pushManager.getSubscription();
      if (existing) {
        await api('/push', { method: 'DELETE', body: { endpoint: existing.endpoint } });
        await existing.unsubscribe();
        return setOn(false);
      }
      if ((await Notification.requestPermission()) !== 'granted') return setError('Allow notifications in your browser settings to get wicket alerts.');
      const { publicKey } = await api<{ publicKey: string }>('/push/key');
      const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: toBytes(publicKey) });
      await api(`/matches/${matchId}/push`, { method: 'POST', body: sub.toJSON() });
      setOn(true);
    } catch (e) { setError(errorText(e)); }
  }
  return (
    <div className="alerts">
      <button className="secondary" aria-pressed={on} onClick={toggle}>{on ? 'Turn off wicket alerts' : 'Turn on wicket alerts'}</button>
      <p className="error" role="alert">{error}</p>
    </div>
  );
}
