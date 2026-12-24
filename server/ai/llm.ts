/**
 * One small client for every provider. Gemini, Groq and OpenRouter all accept the
 * OpenAI "chat completions" request, so only the URL, key and model differ.
 * Providers are tried in order; one that is rate limited is skipped until it recovers.
 */
interface Provider { name: string; url: string; key: string; model: string; blockedUntil: number }
export interface LlmRequest { system: string; user: string; maxTokens: number; timeoutMs: number }
export interface Llm {
  enabled: boolean;
  providers: string[];
  /** Returns the parsed JSON object, or null if no provider gave one in time. Never throws. */
  json(req: LlmRequest): Promise<Record<string, any> | null>;
}

export function providersFromEnv(env = process.env): Omit<Provider, 'blockedUntil'>[] {
  const all = [
    { name: 'gemini', url: env.GEMINI_BASE_URL || 'https://generativelanguage.googleapis.com/v1beta/openai', key: env.GEMINI_API_KEY, model: env.GEMINI_MODEL || 'gemini-3.5-flash-lite' },
    { name: 'groq', url: env.GROQ_BASE_URL || 'https://api.groq.com/openai/v1', key: env.GROQ_API_KEY, model: env.GROQ_MODEL || 'openai/gpt-oss-20b' },
    { name: 'openrouter', url: env.OPENROUTER_BASE_URL || 'https://openrouter.ai/api/v1', key: env.OPENROUTER_API_KEY, model: env.OPENROUTER_MODEL || 'openai/gpt-oss-20b' },
  ];
  const order = (env.LLM_ORDER || 'gemini,groq,openrouter').split(',').map((s) => s.trim());
  return order.flatMap((name) => all.filter((p) => p.name === name && p.key)) as Omit<Provider, 'blockedUntil'>[];
}

/** Models sometimes wrap JSON in prose or code fences: take the outermost {...}. */
export function extractJson(text: string): Record<string, any> | null {
  const from = text.indexOf('{');
  const to = text.lastIndexOf('}');
  if (from < 0 || to <= from) return null;
  try { return JSON.parse(text.slice(from, to + 1)); } catch { return null; }
}

export function createLlm(list = providersFromEnv()): Llm {
  const providers: Provider[] = list.map((p) => ({ ...p, blockedUntil: 0 }));

  async function call(p: Provider, req: LlmRequest, signal: AbortSignal) {
    const res = await fetch(`${p.url}/chat/completions`, {
      method: 'POST', signal,
      headers: { 'content-type': 'application/json', authorization: `Bearer ${p.key}` },
      body: JSON.stringify({
        model: p.model, temperature: 0.4, max_tokens: req.maxTokens, reasoning_effort: 'low',
        messages: [{ role: 'system', content: req.system }, { role: 'user', content: req.user }],
      }),
    });
    if (!res.ok) {
      const retryAfter = Number(res.headers.get('retry-after')) || (res.status === 429 ? 60 : 0);
      if (res.status === 429) p.blockedUntil = Date.now() + retryAfter * 1000;
      if (res.status === 401 || res.status === 403) p.blockedUntil = Date.now() + 600_000;
      throw new Error(`HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
    }
    const body: any = await res.json();
    return extractJson(String(body.choices?.[0]?.message?.content ?? ''));
  }

  return {
    enabled: providers.length > 0,
    providers: providers.map((p) => `${p.name} (${p.model})`),
    async json(req) {
      const signal = AbortSignal.timeout(req.timeoutMs); // one deadline for the whole chain
      for (const p of providers) {
        if (signal.aborted) break;
        if (p.blockedUntil > Date.now()) continue;
        try {
          const parsed = await call(p, req, signal);
          if (parsed) return parsed;
          console.warn(`[llm] ${p.name}: reply was not JSON`);
        } catch (e) {
          console.warn(`[llm] ${p.name}: ${(e as Error).message}`);
        }
      }
      return null;
    },
  };
}
