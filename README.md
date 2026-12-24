# Krikbuzz Live

A live cricket match centre: every ball reaches every fan in under a second, a fan who drops off gets each missed ball back in order, and the AI is built so it cannot invent a statistic.

**Live link:** _add after deploying_

**Test logins** (public on purpose; the admin can only bowl extra balls)

| Role | Email | Password |
| --- | --- | --- |
| Fan | fan@krikbuzz.test | _the FAN_PASSWORD you set_ |
| Admin | admin@krikbuzz.test | _the ADMIN_PASSWORD you set_ |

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

**Keep it awake.** A free Render service sleeps after 15 minutes without traffic, which also stops the demo match. Point an uptime monitor at `/api/health` every 5 minutes, or use a paid instance. Free Render databases expire after 30 days.

**AI quota.** The demo bowls about 34,000 balls a day, more than any free tier allows as one call each. Commentary is therefore batched, paused when nobody is watching, and capped by `COMMENTARY_DAILY_CALLS`. Past the cap, balls keep a line written from the ball data and are not marked "AI".

## Feature status

| | Requirement | Status |
| --- | --- | --- |
| M1 | Auth and roles | Done. scrypt hashes, JWT, role read from the database on every request |
| M2 | Live feed and scorecard | Done. Gapless `seq`; scorecard proven equal to a replay of the balls |
| M3 | Realtime and replay | Done. Load test: 50 clients on each of 2 instances, nothing missed (local) |
| M4 | Predictions | Done. Locked by a row lock, one per over by a unique constraint |
| M5 | Fan chat | Done. 5 per 10 s, word list plus AI moderation, 422 on abuse |
| M6 | AI commentary and Ask | Done. Needs an AI key; without one it uses templates and keyword routing |
| M7 | Product quality | Done. Mobile first; loading, empty, error and offline states; keyboard tabs; live regions |
| G1 | Two instances with Redis | Done. Tested locally as two processes sharing Postgres and Redis; the live link runs one instance |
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

_Add a row for each later session, including what you changed by hand._
