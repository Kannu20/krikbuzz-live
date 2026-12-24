# Architecture

One Node service serves the API, the WebSocket hub and the web app. Postgres holds everything. Redis is added only when there is more than one instance.

```mermaid
flowchart LR
  Sim[Simulator<br/>one ball per 2.5 s] --> Bowl["bowl()<br/>one transaction"]
  Admin[Admin simulate] --> Bowl
  Bowl -->|ball, score, points| PG[(Postgres)]
  Bowl -->|after commit| Bus{{Bus: in-process or Redis}}
  Bus --> H1[Hub, instance 1] --> F1[Fans]
  Bus --> H2[Hub, instance 2] --> F2[Fans]
  H1 & H2 -. missed balls .-> PG
  Bowl -. queued, never awaited .-> AI[AI commentary<br/>and summary] --> LLM[Gemini / Groq / OpenRouter]
  AI -->|separate message| Bus
  F1 -->|predict, chat, ask| API[REST API] --> PG
```

## Where to look

| File | Job |
| --- | --- |
| `shared/cricket.ts` | The scoring rules, as pure functions. Used by both server and browser |
| `server/simulator.ts` | Decides what happens on the next ball |
| `server/matches.ts` | `bowl()`: the only code that changes a score |
| `server/runner.ts` | Keeps the demo live; picks which instance bowls |
| `server/hub.ts` | WebSocket fan-out and replay |
| `server/predictions.ts` | Locking and the leaderboard |
| `server/ai/` | Commentary, Ask, summary, moderation and their guardrails |
| `web/src/useMatch.ts` | Client connection, reconnect and offline copy |

## Data model

| Table | Key | Notes |
| --- | --- | --- |
| `users` | `id`, unique `email` | Role is `fan` or `admin` |
| `matches` | `id` | `state` is the current scorecard as JSON |
| `balls` | (`match_id`, `seq`) | The source of truth. `payload` is the exact message fans receive |
| `predictions` | unique (`match_id`, `game`, `innings`, `over`, `user_id`) | `open`, then `scored` or `void` |
| `chat_messages` | `id` | `hidden` when moderation takes one down late |
| `summaries`, `push_subscriptions`, `leases`, `settings` | | Innings summaries, push, simulator lease, push keys |

`matches.state` is a cached result: replaying `balls` gives the same answer, and a test proves it. The demo loops forever, so `game` counts the loops while `seq` never resets.

## How the hard parts work

**One ball.** `bowl()` locks the match row, decides the delivery, then writes the ball, the new score and any prediction points in one transaction. It publishes only after the commit, so fans never see a ball that was rolled back.

**Reconnect.** The client remembers the last `seq` it applied and reconnects with `since=<seq>`. In the hub, joins and new balls for a match pass through one queue. A join sends everything after `since` up to the room's latest ball, and only then becomes a live client, so its next ball is exactly the next `seq`. Replays come from memory (the last 1,000 balls), so a crowd reconnecting together does not hit the database. If a fan was away so long that balls were pruned, `hello.gap` tells the client to load a fresh snapshot.

**Lost messages.** Redis pub/sub does not guarantee delivery. The hub notices a jump in `seq` and reads the missing balls from Postgres. If Redis is down altogether, each hub checks Postgres whenever a watched match goes quiet.

**Two instances, one simulator.** An instance bowls only while it holds a 5-second lease in Postgres. If it crashes, another takes over in under 8 seconds. Even if two bowled at once, the row lock and the (`match_id`, `seq`) key keep the feed correct.

**Prediction locking.** Inserting a prediction takes a shared lock on the match row, and bowling needs an exclusive one. The over cannot start between the check and the insert. The unique constraint stops duplicates even if ten requests arrive together.

**The AI cannot invent a stat.**

- *Ask the match:* the model never writes the answer. It only picks from a fixed list of tools and arguments. Our code validates the choice, reads the scorecard and writes the sentence. A prompt injection can at worst pick the wrong tool.
- *Commentary and summaries:* the model does write these, so each line is checked. Any number, player, event or fielding position that is not in the ball data rejects the line, and the template stays.

**AI never delays the feed.** Each ball goes out at once with a line built from its data. A separate queue sends recent balls to the model and publishes the improved lines later as `commentary` messages.

## Choices and trade-offs

| Choice | Why | Cost |
| --- | --- | --- |
| Ask uses fixed tools, not SQL written by a model | Wrong numbers are impossible, not just unlikely | Questions outside the 18 tools are refused |
| Commentary is batched every 12 s | Fits real quotas | The AI line appears a few seconds after the ball |
| Template line first | Fans never see an empty ball, even if the AI is down | The text changes once |
| Moderation waits 1.5 s, then lets the message through | A slow model must not freeze chat | A bad message can show briefly; a late verdict removes it for everyone |
| Old demo games are pruned (current and 2 before are kept) | 34,000 balls a day would fill a free database | No history beyond that; predictions and points are kept |
| Predictions open up to 2 overs ahead | An over can end while the request is travelling | Slightly looser than "next over only"; the app offers only the next one. Set `PREDICTION_LOOKAHEAD=1` to tighten |
| Token in `localStorage` | Simple Bearer auth, as the contract asks | Script injection could read it, so the CSP allows only our own scripts |
| Ask works without logging in | Lower barrier for fans | Limited to 20 a minute per user or address |

## What breaks first at 100,000 fans

1. **One instance's fan-out.** Each ball means 100,000 sends in one thread. At 10,000 fans per instance, that is about 10 instances behind a load balancer. This design already allows it: add instances and set `REDIS_URL`.
2. **Everyone reconnecting at once** after a deploy or outage. Clients already back off with jitter and replays come from memory. The snapshot request does hit Postgres, so it should be cached for a second in Redis or a CDN.
3. **Chat.** One message to 100,000 fans is 100,000 sends, and chat has no upper limit. It needs smaller rooms, or sampling and batching into one update a second.
4. **Prediction writes.** Everyone predicts in the same few seconds and shares one row lock with the simulator. Those writes should go to a queue, with the over's cut-off checked against its start time.
5. **The leaderboard query** adds up all scored predictions each time. It should become a Redis sorted set.

These are estimates from the design. The largest load actually tested is 200 clients on one instance.

## Tests

- `tests/cricket.test.ts`: scoring rules, plus 30 simulated matches where every total must agree.
- `tests/ai.test.ts`: guardrails, using lines and routes a misbehaving model might return.
- `tests/contract.test.ts`: the required API and WebSocket contract over real HTTP, including races.
- `scripts/loadtest.ts`: a copy of the graders' realtime test for the live link.
