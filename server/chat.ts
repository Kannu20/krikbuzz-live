import { breaksRules, modelBlocks } from './ai/moderation.ts';
import type { Llm } from './ai/llm.ts';
import type { User } from './auth.ts';
import type { Bus } from './bus.ts';
import { config } from './config.ts';
import type { Db } from './db.ts';
import { HttpError } from './http.ts';
import type { RateLimiter } from './ratelimit.ts';

const blocked = () => new HttpError(422, 'message_blocked', 'That message breaks the chat rules, so it was not sent. Keep it about the cricket.');

export function createChat(db: Db, bus: Bus, llm: Llm, limiter: RateLimiter) {
  /** Take down a message the model flagged after we had already stopped waiting for it. */
  async function hide(matchId: string, id: number) {
    await db.query('UPDATE chat_messages SET hidden = true WHERE id = $1', [id]);
    bus.publish({ type: 'chat_removed', matchId, id });
  }

  return {
    async post(matchId: string, user: User, body: any) {
      const text = typeof body?.text === 'string' ? body.text.trim() : '';
      if (!text || text.length > 280) throw new HttpError(400, 'invalid_text', 'Write a message of 1 to 280 characters.');

      // Limit first: blocked messages count too, and spam never reaches the paid model.
      const wait = await limiter.hit(`chat:${matchId}:${user.id}`, config.chatLimit, config.chatWindowMs);
      if (wait > 0) {
        const retryAfter = Math.max(1, Math.ceil(wait / 1000));
        throw new HttpError(429, 'rate_limited', `You can send ${config.chatLimit} messages every ${config.chatWindowMs / 1000} seconds. Try again in ${retryAfter} s.`, { retryAfter });
      }

      if (breaksRules(text)) throw blocked();
      const opinion = modelBlocks(text, llm, 10_000);
      const inTime = await Promise.race([opinion, new Promise<'late'>((r) => setTimeout(r, config.moderationTimeoutMs, 'late'))]);
      if (inTime === true) throw blocked();

      const [row] = await db.query(
        'INSERT INTO chat_messages (match_id, user_id, text) VALUES ($1, $2, $3) RETURNING id, created_at', [matchId, user.id, text]);
      const message = { id: Number(row!.id), userId: user.id, name: user.name, text, at: new Date(row!.created_at).toISOString() };
      bus.publish({ type: 'chat', matchId, message });
      if (inTime === 'late') void opinion.then((b) => (b ? hide(matchId, message.id) : undefined)).catch((e) => console.error('[chat]', e.message));
      return message;
    },

    async recent(matchId: string) {
      const rows = await db.query(
        `SELECT c.id, c.user_id AS "userId", u.name, c.text, c.created_at AS at FROM chat_messages c JOIN users u ON u.id = c.user_id
         WHERE c.match_id = $1 AND NOT c.hidden ORDER BY c.id DESC LIMIT 50`, [matchId]);
      return rows.reverse().map((r) => ({ ...r, id: Number(r.id) }));
    },
  };
}
