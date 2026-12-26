# Krikbuzz Live

A live cricket match centre: fans subscribe to deliveries over WebSockets, a fan who drops off gets each missed ball back in order, and the AI is built so it cannot invent a statistic.

**Live demo** [Krikbuzz Live](https://krikbuzz-live-r41r.onrender.com/)

On 26 December 2026, the public deployment at commit `1241417` passed a 30-second test with 50 WebSocket clients. All 11 measured balls reached all 50 clients in order (550 deliveries, zero missed or repeated). The conservative maximum time from ball timestamp to receipt was 274 ms. The longest interval between balls was 2.628 s. Reconnecting with `since=277` returned sequences 278 through 282 in order.

**Local test logins** after copying .env.example. Set separate hosted credentials and share the hosted admin login privately with the evaluator.

| Role | Email | Password |
| --- | --- | --- |
| Fan | fan@krikbuzz.test | `fan12345` |
| Admin | admin@krikbuzz.test | `admin12345` |

How it works and why: [ARCHITECTURE.md](ARCHITECTURE.md)

## Run it

Needs Node 22 or newer. No database, Redis or API key is required.

```bash
npm install
cp .env.example .env
npm run dev          # http://localhost:5173
```

| Command | What it does |
| --- | --- |
| `npm test` | Unit and contract tests against a real (in-process) Postgres |
| `npm run build && npm start` | Production build on http://localhost:3000 |
| `npm run check:llm` | One real call per AI job, to check your keys |
| `npm run loadtest -- <url> 50 30` | 50 WebSocket clients for 30 s, then a reconnect test |
| `docker compose up --build` | Two instances with Postgres and Redis, on ports 3001 and 3002 |

## Deploy on Render

1. Push this repo to GitHub, then in Render choose **New > Blueprint** and select it. `render.yaml` creates the web service and database.
2. Fill in `ADMIN_PASSWORD`, `FAN_PASSWORD` and at least one AI key when asked.
3. Run `npm run loadtest -- https://<your-app>.onrender.com 50 30`. Every line should say PASS.

**Submission hosting.** The example Blueprint selects free resources. For the January 31 evaluation, choose an always-on service and a persistent database that stays active through the deadline. Free Render services sleep and free Render databases expire after 30 days. Budget for retained ball history and model usage. Verify the public URL in an incognito window.

**AI quota.** At 2.5 seconds per delivery the demo creates about 34,560 deliveries per day. A background worker batches up to 12 pending deliveries. Each delivery keeps its template until the provider returns a line that passes validation. The backlog survives restarts. Confirm provider throughput with a real key.

## Feature status

| | Requirement | Status |
| --- | --- | --- |
| M1 | Auth and roles | Done. scrypt hashes, JWT, role read from the database on every request |
| M2 | Live feed and scorecard | Done. Gapless `seq`; scorecard proven equal to a replay of the balls |
| M3 | Realtime and replay | 50-client fan-out and long replay covered by contract tests. The hosted run is recorded above. |
| M4 | Predictions | Done. Locked by a row lock, one per over by a unique constraint |
| M5 | Fan chat | Done. 5 per 10 s, word list plus AI moderation, 422 on abuse |
| M6 | AI commentary and Ask | Provider integration implemented. Hosted AI needs a working key and adequate quota. Without a key the app uses templates and keyword routing |
| M7 | Product quality | Done. Mobile first; loading, empty, error and offline states; keyboard tabs; live regions |
| G1 | Two instances with Redis | Two-instance configuration provided in Compose. Hosted topology requires deployment verification |
| G2 | Innings summary | Done. Three highlights, every number checked |
| Bonus | Wicket push, offline PWA, voice Ask | Done. Voice needs a browser with speech recognition, such as Chrome |

## API

Errors look like `{ "error": "over_locked", "message": "That over has already started..." }`.

| Endpoint | Notes |
| --- | --- |
| `GET /api/health` | `{ "status": "ok" }` |
| `POST /api/auth/signup`, `POST /api/auth/login` | `{ token, user }`. Send `Authorization: Bearer <token>` |
| `GET /api/matches`, `GET /api/matches/:id` | List; one match with recent balls and chat |
| `GET /api/matches/:id/balls?since=<seq>` | `{ balls, oldestSeq, lastSeq }` |
| `WS /ws?matchId=<id>&since=<seq>` | `hello`, then missed balls, then live. Other types: `commentary`, `chat`, `chat_removed`, `over_result`, `summary` |
| `POST /api/matches/:id/predictions` | `{ innings, over, bucket }`. Overs start at 1. 409 if locked or repeated |
| `GET /api/matches/:id/leaderboard` | Top 20 |
| `GET`, `POST /api/matches/:id/chat` | `{ text }`. 422 if abusive, 429 if too fast |
| `POST /api/matches/:id/ask` | `{ question }` gives `{ answer, answered, tools, asOfSeq }` |
| `POST /api/matches/:id/simulate` | Admin only. `{ outcome?, balls? }`; outcome is one of `0 1 2 3 4 6 W WD NB LB` |

## AI usage log

AI tools are allowed in this round. This is what was used, and for what.

| Date | Tool | Used for | Checked by |
| --- | --- | --- | --- |
| 22 Dec 2026 | Claude (Opus 5.6) | Wrote the first complete version: server, web app, tests and docs, from the problem statement | Automated tests, local load test, browser check |

| 26 Dec 2026 | OpenAI Codex | Reviewed the contract, corrected replay, commentary retries and moderation, extended contract and latency checks | See CI for the reviewed revision. Public-host and provider checks require a deployment. |
