import { generateVAPIDKeys, sendNotification } from 'web-push';
import type { Ball } from '../shared/cricket.ts';
import type { Db } from './db.ts';
import { HttpError } from './http.ts';

/** We POST to whatever endpoint a browser gives us, so only real push services are accepted. */
const PUSH_HOSTS = [/^fcm\.googleapis\.com$/, /\.push\.services\.mozilla\.com$/, /\.notify\.windows\.com$/, /\.push\.apple\.com$/];

export async function createPush(db: Db) {
  // Keys are generated once and kept in the database: nothing to configure, nothing secret in the repo.
  await db.query(`INSERT INTO settings (key, value) VALUES ('vapid', $1) ON CONFLICT DO NOTHING`, [JSON.stringify(generateVAPIDKeys())]);
  const vapid = (await db.query(`SELECT value FROM settings WHERE key = 'vapid'`))[0]!.value as { publicKey: string; privateKey: string };
  const vapidDetails = { subject: 'mailto:push@example.com', ...vapid };

  return {
    publicKey: vapid.publicKey,

    async subscribe(matchId: string, body: any) {
      const { endpoint, keys } = body ?? {};
      let url: URL;
      try { url = new URL(endpoint); } catch { throw new HttpError(400, 'invalid_subscription', 'The push subscription is not valid.'); }
      if (url.protocol !== 'https:' || !PUSH_HOSTS.some((h) => h.test(url.hostname)) || typeof keys?.p256dh !== 'string' || typeof keys?.auth !== 'string') {
        throw new HttpError(400, 'invalid_subscription', 'The push subscription is not valid.');
      }
      await db.query(
        `INSERT INTO push_subscriptions (endpoint, match_id, keys) VALUES ($1, $2, $3)
         ON CONFLICT (endpoint) DO UPDATE SET match_id = EXCLUDED.match_id, keys = EXCLUDED.keys`,
        [endpoint, matchId, JSON.stringify({ p256dh: keys.p256dh, auth: keys.auth })]);
    },

    unsubscribe: (endpoint: unknown) => db.query('DELETE FROM push_subscriptions WHERE endpoint = $1', [String(endpoint)]),

    async wicket(ball: Ball) {
      const subs = await db.query('SELECT endpoint, keys FROM push_subscriptions WHERE match_id = $1', [ball.matchId]);
      const payload = JSON.stringify({
        title: `Wicket! ${ball.wicket!.player} is out`,
        body: `${ball.battingTeam} ${ball.score.runs}/${ball.score.wickets} (${ball.score.overs}). ${ball.commentary}`,
        matchId: ball.matchId,
      });
      await Promise.all(subs.map(async (s) => {
        try {
          await sendNotification({ endpoint: s.endpoint, keys: s.keys }, payload, { vapidDetails, TTL: 60, timeout: 10_000 });
        } catch (e: any) {
          // 404 and 410 mean the browser unsubscribed: forget it.
          if (e?.statusCode === 404 || e?.statusCode === 410) await this.unsubscribe(s.endpoint);
        }
      }));
    },
  };
}
