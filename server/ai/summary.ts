import { type Innings, type Team, extrasTotal, oversText, ratePerOver } from '../../shared/cricket.ts';
import { numbersComeFrom, playersIn } from './grounding.ts';
import type { Llm } from './llm.ts';

export interface Summary { innings: number; batting: string; headline: string; highlights: string[]; source: 'ai' | 'template' }

/** The code picks the three highlights and all the numbers; the model may only reword them. */
export function factualSummary(i: Innings, teams: Team[]): Summary {
  const name = teams.find((t) => t.short === i.batting)!.name;
  const bat = i.batters.toSorted((a, b) => b.runs - a.runs || a.balls - b.balls)[0]!;
  const bowl = i.bowlers.toSorted((a, b) => b.wickets - a.wickets || a.runs - b.runs)[0]!;
  const over = i.overs.toSorted((a, b) => b.runs - a.runs)[0]!;
  return {
    innings: i.number, batting: i.batting, source: 'template',
    headline: `${name} finished on ${i.runs}/${i.wickets} in ${oversText(i.legalBalls)} overs, at ${ratePerOver(i.runs, i.legalBalls)} an over with ${extrasTotal(i)} extras.`,
    highlights: [
      `${bat.name} top-scored with ${bat.runs} off ${bat.balls} balls.`,
      `${bowl.name} was the best bowler with ${bowl.wickets}/${bowl.runs}.`,
      `Over ${over.over} from ${over.bowler} was the biggest, going for ${over.runs}.`,
    ],
  };
}

const SYSTEM = `You are a cricket writer. Reword the headline and the three highlights to be vivid and short (under 25 words each).
Keep every number and name exactly as given, attached to the same fact. Add no other numbers, names or events. Digits only, no number words.
Reply with JSON only: {"headline":"...","highlights":["...","...","..."]}`;

export async function writeSummary(i: Innings, teams: Team[], llm: Llm): Promise<Summary> {
  const facts = factualSummary(i, teams);
  if (!llm.enabled) return facts;
  const reply = await llm.json({
    system: SYSTEM, user: JSON.stringify({ headline: facts.headline, highlights: facts.highlights }), maxTokens: 800, timeoutMs: 15_000,
  });
  const players = teams.flatMap((t) => t.players);
  // Each sentence is checked against its own source sentence, not the whole summary.
  const ok = (text: unknown, source: string): text is string => typeof text === 'string' && text.length > 10 && text.length < 240
    && numbersComeFrom(text, source) && playersIn(text, players).every((p) => source.includes(p));
  if (!ok(reply?.headline, facts.headline) || !Array.isArray(reply.highlights) || reply.highlights.length !== 3) return facts;
  if (!facts.highlights.every((source, n) => ok(reply.highlights[n], source))) return facts;
  return { ...facts, headline: reply.headline, highlights: reply.highlights, source: 'ai' };
}
