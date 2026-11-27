CREATE TABLE IF NOT EXISTS projects (
  id           text PRIMARY KEY,
  name         text NOT NULL,
  api_key_hash text NOT NULL UNIQUE,
  created_at   timestamptz NOT NULL DEFAULT now()
);

-- the newest link of each project's hash chain; locked while a batch is appended
CREATE TABLE IF NOT EXISTS chain_heads (
  project_id text PRIMARY KEY REFERENCES projects(id),
  seq        bigint NOT NULL DEFAULT 0,
  hash       text   NOT NULL
);

CREATE TABLE IF NOT EXISTS events (
  project_id     text        NOT NULL REFERENCES projects(id),
  seq            bigint      NOT NULL,
  id             uuid        NOT NULL,
  ts             timestamptz NOT NULL,
  received_at    timestamptz NOT NULL DEFAULT now(),
  session_id     text,
  user_id        text,
  client_name    text,
  client_version text,
  server_name    text,
  server_version text,
  tool           text        NOT NULL,
  args           jsonb,
  status         text        NOT NULL CHECK (status IN ('ok', 'error')),
  error          text,
  duration_ms    integer     NOT NULL,
  prev_hash      text        NOT NULL,
  hash           text        NOT NULL,
  PRIMARY KEY (project_id, seq),
  UNIQUE (project_id, id)
);

CREATE INDEX IF NOT EXISTS events_project_ts ON events (project_id, ts DESC);
CREATE INDEX IF NOT EXISTS events_project_session ON events (project_id, session_id, ts);
CREATE INDEX IF NOT EXISTS events_project_tool ON events (project_id, tool, ts DESC);

ALTER TABLE projects ADD COLUMN IF NOT EXISTS retention_days integer;

-- events up to seq were removed by retention; verification starts from this link
CREATE TABLE IF NOT EXISTS chain_checkpoints (
  project_id text NOT NULL REFERENCES projects(id),
  seq        bigint NOT NULL,
  hash       text   NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (project_id, seq)
);

ALTER TABLE chain_checkpoints ADD COLUMN IF NOT EXISTS sig text;

ALTER TABLE chain_heads ADD COLUMN IF NOT EXISTS sig text;

-- dashboard logins: the cookie holds a random token, never the API key
CREATE TABLE IF NOT EXISTS dashboard_sessions (
  token_hash text PRIMARY KEY,
  project_id text NOT NULL REFERENCES projects(id),
  expires_at timestamptz NOT NULL
);

CREATE TABLE IF NOT EXISTS viewer_keys (
  id         uuid PRIMARY KEY,
  project_id text NOT NULL REFERENCES projects(id),
  label      text NOT NULL,
  key_hash   text NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE dashboard_sessions ADD COLUMN IF NOT EXISTS role text NOT NULL DEFAULT 'admin';
ALTER TABLE dashboard_sessions ADD COLUMN IF NOT EXISTS viewer_id uuid;

CREATE TABLE IF NOT EXISTS alert_rules (
  id             uuid PRIMARY KEY,
  project_id     text NOT NULL REFERENCES projects(id),
  name           text NOT NULL,
  kind           text NOT NULL CHECK (kind IN ('tool', 'amount', 'failures')),
  tool_pattern   text NOT NULL,
  arg_path       text,
  threshold      double precision,
  window_minutes integer,
  webhook_url    text,
  created_at     timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS alerts (
  id         uuid PRIMARY KEY,
  project_id text NOT NULL REFERENCES projects(id),
  rule_id    uuid REFERENCES alert_rules(id) ON DELETE SET NULL,
  rule_name  text NOT NULL,
  event_seq  bigint,
  message    text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS alerts_project_created ON alerts (project_id, created_at DESC)
