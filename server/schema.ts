/** Idempotent, so it runs safely on every boot. */
export const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id            TEXT PRIMARY KEY,
  email         TEXT NOT NULL UNIQUE,
  name          TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role          TEXT NOT NULL DEFAULT 'fan' CHECK (role IN ('fan', 'admin')),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS matches (
  id         TEXT PRIMARY KEY,
  title      TEXT NOT NULL,
  venue      TEXT NOT NULL,
  mode       TEXT NOT NULL CHECK (mode IN ('auto', 'manual')),
  teams      JSONB NOT NULL,
  state      JSONB NOT NULL,          -- current scorecard; always equal to replaying the balls
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS balls (
  match_id    TEXT   NOT NULL REFERENCES matches(id),
  seq         INT    NOT NULL,        -- 1, 2, 3... per match, never reused, never resets
  game        INT    NOT NULL,
  innings     INT    NOT NULL,
  over        INT    NOT NULL,
  batter      TEXT   NOT NULL,
  bowler      TEXT   NOT NULL,
  bat_runs    INT    NOT NULL,
  extras      INT    NOT NULL,
  extra_type  TEXT,
  wicket_kind TEXT,
  payload     JSONB  NOT NULL,        -- the exact message fans receive
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (match_id, seq)         -- also makes replay ("seq > ?") an index range scan
);

ALTER TABLE balls ADD COLUMN IF NOT EXISTS commentary_retry_at TIMESTAMPTZ NOT NULL DEFAULT now();
CREATE INDEX IF NOT EXISTS balls_pending_commentary ON balls (match_id, commentary_retry_at, seq)
  WHERE payload->>'commentarySource' = 'template';

CREATE TABLE IF NOT EXISTS predictions (
  id         BIGSERIAL PRIMARY KEY,
  match_id   TEXT NOT NULL REFERENCES matches(id),
  game       INT  NOT NULL,
  innings    INT  NOT NULL,
  over       INT  NOT NULL,
  user_id    TEXT NOT NULL REFERENCES users(id),
  bucket     TEXT NOT NULL CHECK (bucket IN ('0-5', '6-10', '11+')),
  status     TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'scored', 'void')),
  points     INT  NOT NULL DEFAULT 0,
  runs       INT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (match_id, game, innings, over, user_id)   -- one prediction per fan per over
);
CREATE INDEX IF NOT EXISTS predictions_leaderboard ON predictions (match_id, user_id) WHERE status = 'scored';

CREATE TABLE IF NOT EXISTS chat_messages (
  id         BIGSERIAL PRIMARY KEY,
  match_id   TEXT NOT NULL REFERENCES matches(id),
  user_id    TEXT NOT NULL REFERENCES users(id),
  text       TEXT NOT NULL,
  hidden     BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS chat_recent ON chat_messages (match_id, id DESC);

CREATE TABLE IF NOT EXISTS summaries (
  match_id TEXT NOT NULL REFERENCES matches(id),
  game     INT  NOT NULL,
  innings  INT  NOT NULL,
  payload  JSONB NOT NULL,
  PRIMARY KEY (match_id, game, innings)
);

CREATE TABLE IF NOT EXISTS push_subscriptions (
  endpoint   TEXT PRIMARY KEY,
  match_id   TEXT NOT NULL REFERENCES matches(id),
  keys       JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Which server instance is running the simulator right now.
CREATE TABLE IF NOT EXISTS leases (
  name       TEXT PRIMARY KEY,
  owner      TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL
);

CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value JSONB NOT NULL);
`;
