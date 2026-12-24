/** Checks your API keys and models with one real call per job: npm run check:llm */
import { ask } from '../server/ai/ask.ts';
import { factsFor, lineIsGrounded } from '../server/ai/commentary.ts';
import { createLlm, providersFromEnv } from '../server/ai/llm.ts';
import { modelBlocks } from '../server/ai/moderation.ts';
import { nextDelivery } from '../server/simulator.ts';
import { type Ball, applyDelivery, newGame } from '../shared/cricket.ts';
import { JAI, MUM } from '../shared/teams.ts';

const list = providersFromEnv();
if (!list.length) { console.error('No key found. Put GEMINI_API_KEY, GROQ_API_KEY or OPENROUTER_API_KEY in .env'); process.exit(1); }
const teams = [JAI, MUM];
let s = newGame('check', teams, 1, 'JAI');
for (let i = 0; i < 40; i++) s = applyDelivery(s, nextDelivery(s, teams, Math.random), teams);
const ball = { seq: 1, label: '4.3', batter: 'Aarav Shekhawat', bowler: 'Zaid Merchant', batRuns: 4, runs: 4, extras: 0, extraType: null, wicket: null, zone: 'extra cover', shot: 'driven', length: 'full', score: { runs: 47, wickets: 2 }, battingTeam: 'JAI' } as unknown as Ball;

for (const p of list) {
  const llm = createLlm([p]);
  const t = performance.now();
  const reply = await llm.json({ system: 'Write one line of cricket commentary for each ball using only its data. Reply with JSON only: {"lines":[{"seq":1,"text":"..."}]}', user: JSON.stringify([factsFor(ball)]), maxTokens: 500, timeoutMs: 20_000 });
  const line = reply?.lines?.[0]?.text;
  console.log(`\n${p.name} (${p.model}), ${Math.round(performance.now() - t)} ms`);
  console.log('  commentary:', line ?? 'NO REPLY', '| grounded:', lineIsGrounded(line, ball, teams.flatMap((x) => x.players)));
  const a = await ask('bhai sabse zyada run kisne banaye?', s, teams, llm);
  console.log('  ask:', a.answer, '| tools:', a.tools.join(','));
  console.log('  moderation (true = blocked):', await modelBlocks('tu bilkul bekaar insaan hai, nikal yahan se', llm, 10_000), await modelBlocks('killer shot, what a player!', llm, 10_000));
}
