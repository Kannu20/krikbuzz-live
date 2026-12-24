import type { Ball } from '../../shared/cricket.ts';
import type { Bus } from '../bus.ts';
import { config } from '../config.ts';
import type { Db } from '../db.ts';
import { ZONES } from '../simulator.ts';
import { numbersIn, playersIn } from './grounding.ts';
import type { Llm } from './llm.ts';

const last = (name: string) => name.split(' ').at(-1)!;

/** An instant line written from the ball data. Fans see this first; AI replaces it seconds later. */
export function templateLine(b: Ball): string {
  const [bat, bowl] = [last(b.batter), last(b.bowler)];
  const pick = (...xs: string[]) => xs[b.seq % xs.length]!;
  if (b.wicket) {
    const w = b.wicket;
    const out = last(w.player);
    switch (w.kind) {
      case 'caught': return `Out! ${out} is caught at ${b.zone} by ${last(w.fielder!)}. ${bowl} strikes.`;
      case 'bowled': return `Bowled! ${bowl} gets one through ${out}.`;
      case 'lbw': return `LBW! ${out} misses it and ${bowl} has his man.`;
      case 'stumped': return `Stumped! ${last(w.fielder!)} whips off the bails and ${out} is gone.`;
      case 'run out': return `Run out! ${out} is short of the crease, ${last(w.fielder!)} with the throw.`;
    }
  }
  if (b.extraType === 'wide') return `Wide from ${bowl}. An extra run to ${b.battingTeam}.`;
  if (b.extraType === 'noball') return `No-ball from ${bowl}. The next one is a free hit.`;
  if (b.extraType === 'legbye') return `Off the pads, and they take a leg bye.`;
  if (b.batRuns === 6) return pick(`SIX! ${bat} clears ${b.zone} off ${bowl}.`, `SIX! ${bowl} goes ${b.length} and ${bat} sends it over ${b.zone}.`);
  if (b.batRuns === 4) return pick(`FOUR! ${b.shot[0]!.toUpperCase()}${b.shot.slice(1)} through ${b.zone} by ${bat}.`, `FOUR! ${bat} beats the field at ${b.zone}.`);
  if (b.batRuns === 0) return pick(`No run. ${b.length[0]!.toUpperCase()}${b.length.slice(1)} from ${bowl}, ${b.shot} by ${bat}.`, `Dot ball from ${bowl} to ${bat}.`);
  return `${bat} gets it towards ${b.zone} for ${b.batRuns}.`;
}

/** The only facts the model is shown for a ball. */
export function factsFor(b: Ball) {
  return {
    seq: b.seq, over: b.label, batter: b.batter, bowler: b.bowler,
    result: b.wicket ? `WICKET, ${b.wicket.kind}` : b.extraType ? b.extraType : b.batRuns === 0 ? 'no run' : `${b.batRuns} off the bat`,
    ...(b.wicket ? { out: b.wicket.player, fielder: b.wicket.fielder } : {}),
    length: b.length, shot: b.shot, ...(b.zone ? { zone: b.zone } : {}),
    score: `${b.score.runs}/${b.score.wickets}`, battingTeam: b.battingTeam,
  };
}

/** Reject an AI line that states anything the ball data does not support. */
export function lineIsGrounded(line: unknown, b: Ball, players: string[]): line is string {
  if (typeof line !== 'string' || line.trim().length < 8 || line.length > 160 || /[\n<>]/.test(line)) return false;
  const t = line.toLowerCase();

  // 1. Every number must be one of this ball's own numbers.
  const [over, ballNo] = b.label.split('.').map(Number) as [number, number];
  const allowed = new Set([b.runs, b.batRuns, b.extras, b.score.runs, b.score.wickets, over, ballNo, Number(b.label), over + 1]);
  if (!numbersIn(line).every((n) => allowed.has(n))) return false;

  // 2. Nobody who was not part of this ball may be named.
  const involved = [b.batter, b.bowler, b.wicket?.player, b.wicket?.fielder];
  if (playersIn(line, players).some((p) => !involved.includes(p))) return false;

  // 3. The event must match: no phantom sixes, boundaries or wickets.
  if (/\b(six|sixer|maximum)\b/.test(t) && b.batRuns !== 6) return false;
  if (/\b(four|boundary)\b/.test(t) && b.batRuns !== 4 && !(b.batRuns === 6 && !/\bfour\b/.test(t))) return false;
  if (/\b(wicket|dismissed|departs|bowled him|caught|stumped|lbw|run out|out!)/.test(t) && !b.wicket) return false;
  if (b.wicket && !/\b(out|gone|wicket|caught|bowled|lbw|stumped|departs|strikes|dismissed|falls)\b/.test(t)) return false;

  // 4. The ball must go where the data says it went.
  return !ZONES.some((z) => z !== b.zone && z !== 'point' && t.includes(z));
}

const SYSTEM = `You are a lively cricket commentator. For each ball you get, write ONE line of commentary, under 18 words.
Rules:
- Use only the facts in that ball's data. Do not add numbers, milestones, history, crowd figures, speeds, or any player who is not listed.
- "zone" is where the ball went. If there is no zone, do not say where it went.
- Vary your wording. Plain text, no emojis.
Reply with JSON only: {"lines":[{"seq":<seq>,"text":"<line>"}]}`;

/**
 * Writes AI commentary beside the live feed, never in front of it. Balls are published
 * first; this queue then sends them to the model a few at a time and publishes the lines
 * as a separate message. If the model is slow, down or out of quota, fans keep the template line.
 */
export function createCommentator(db: Db, bus: Bus, llm: Llm) {
  const pending = new Map<string, { ball: Ball; players: string[] }[]>();
  const watchedAt = new Map<string, number>();
  let day = '';
  let callsToday = 0;
  bus.subscribe((m) => { if (m.type === 'watching') watchedAt.set(m.matchId, Date.now()); });

  function withinBudget() {
    const today = new Date().toISOString().slice(0, 10);
    if (today !== day) { day = today; callsToday = 0; }
    return callsToday < config.commentaryDailyCalls;
  }

  async function flush(matchId: string) {
    const batch = pending.get(matchId) ?? [];
    // Nobody watching: keep the newest few so the first visitor gets AI lines, and spend nothing.
    if (Date.now() - (watchedAt.get(matchId) ?? 0) > 60_000) return void pending.set(matchId, batch.slice(-12));
    if (!batch.length || !withinBudget()) return void pending.set(matchId, []);
    pending.set(matchId, []);
    callsToday += 1;
    const reply = await llm.json({
      system: SYSTEM, user: JSON.stringify(batch.map((x) => factsFor(x.ball))), maxTokens: 1500, timeoutMs: 15_000,
    });
    const lines: { ballSeq: number; text: string }[] = [];
    for (const { ball, players } of batch) {
      const text = Array.isArray(reply?.lines) ? reply.lines.find((l: any) => Number(l?.seq) === ball.seq)?.text : undefined;
      if (lineIsGrounded(text, ball, players)) lines.push({ ballSeq: ball.seq, text: text.trim() });
    }
    if (!lines.length) return;
    await db.query(
      `UPDATE balls SET payload = payload || jsonb_build_object('commentary', l.text, 'commentarySource', 'ai')
       FROM jsonb_to_recordset($2::jsonb) AS l("ballSeq" int, text text)
       WHERE match_id = $1 AND seq = l."ballSeq"`, [matchId, JSON.stringify(lines)]);
    bus.publish({ type: 'commentary', matchId, lines });
  }

  let busy = false;
  const timer = llm.enabled ? setInterval(async () => {
    if (busy) return;
    busy = true;
    try { for (const id of pending.keys()) await flush(id); }
    catch (e) { console.error('[commentary]', (e as Error).message); }
    finally { busy = false; }
  }, config.commentaryBatchMs) : undefined;

  return {
    add(ball: Ball, players: string[]) {
      if (!llm.enabled) return;
      const list = pending.get(ball.matchId) ?? [];
      list.push({ ball, players });
      pending.set(ball.matchId, list.slice(-12)); // if the model falls behind, drop the oldest
    },
    touch: (matchId: string) => bus.publish({ type: 'watching', matchId }),
    flush,
    stop: () => clearInterval(timer),
  };
}
