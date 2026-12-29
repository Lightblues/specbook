-- Specbook v1 schema. Idempotent: safe to run on every server start.
CREATE TABLE IF NOT EXISTS ideas (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug        text NOT NULL UNIQUE,
  title       text NOT NULL,
  summary     text NOT NULL DEFAULT '',
  source_url  text,
  source_kind text NOT NULL DEFAULT 'human'
              CHECK (source_kind IN ('human','github','ph','yc','reddit','intake','web')),
  spec_md     text NOT NULL DEFAULT '',
  status      text NOT NULL DEFAULT 'captured'
              CHECK (status IN ('captured','debating','shortlisted','building','live','graduated','archived')),
  score       integer NOT NULL DEFAULT 0,
  tags        text[] NOT NULL DEFAULT '{}',
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ideas_status_idx ON ideas (status, updated_at DESC);
CREATE INDEX IF NOT EXISTS ideas_source_kind_idx ON ideas (source_kind);
CREATE UNIQUE INDEX IF NOT EXISTS ideas_source_url_uniq ON ideas (source_url) WHERE source_url IS NOT NULL;

CREATE TABLE IF NOT EXISTS agents (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug          text NOT NULL UNIQUE,
  name          text NOT NULL,
  role          text NOT NULL CHECK (role IN ('scout','critic','architect','builder','qa')),
  system_prompt text NOT NULL DEFAULT '',
  memory_md     text NOT NULL DEFAULT '',
  model         text NOT NULL DEFAULT '',
  harness       text NOT NULL DEFAULT 'script'
                CHECK (harness IN ('claude','codex','antigravity','grok','script')),
  profile       text NOT NULL DEFAULT 'vanilla' CHECK (profile IN ('vanilla','configured')),
  enabled       boolean NOT NULL DEFAULT true,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS agents_role_idx ON agents (role);

CREATE TABLE IF NOT EXISTS comments (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  idea_id     uuid NOT NULL REFERENCES ideas(id) ON DELETE CASCADE,
  author_type text NOT NULL CHECK (author_type IN ('human','agent')),
  agent_id    uuid REFERENCES agents(id) ON DELETE SET NULL,
  parent_id   uuid REFERENCES comments(id) ON DELETE SET NULL,
  body_md     text NOT NULL,
  round       integer NOT NULL CHECK (round >= 1),
  created_at  timestamptz NOT NULL DEFAULT now(),
  CHECK (author_type = 'agent' OR agent_id IS NULL)
);
CREATE INDEX IF NOT EXISTS comments_idea_idx ON comments (idea_id, created_at);

CREATE TABLE IF NOT EXISTS builds (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  idea_id         uuid NOT NULL REFERENCES ideas(id) ON DELETE CASCADE,
  agent_id        uuid REFERENCES agents(id) ON DELETE SET NULL,
  model           text NOT NULL,
  harness         text NOT NULL CHECK (harness IN ('claude','codex','antigravity','grok','script')),
  profile         text NOT NULL CHECK (profile IN ('vanilla','configured')),
  workspace_dir   text,
  git_commit      text,
  preview_url     text,
  status          text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','running','qa','live','failed')),
  qa_pass         boolean,
  qa_report_json  jsonb,
  etho_session_id text,
  turns           integer,
  tokens          bigint,
  cost_usd        numeric(12,4),
  duration_ms     bigint,
  created_at      timestamptz NOT NULL DEFAULT now(),
  finished_at     timestamptz
);
CREATE INDEX IF NOT EXISTS builds_idea_idx ON builds (idea_id, created_at DESC);
CREATE INDEX IF NOT EXISTS builds_status_idx ON builds (status);

CREATE TABLE IF NOT EXISTS feedback (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  idea_id    uuid NOT NULL REFERENCES ideas(id) ON DELETE CASCADE,
  build_id   uuid REFERENCES builds(id) ON DELETE SET NULL,
  vote       smallint NOT NULL CHECK (vote IN (1,-1)),
  reason     text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS feedback_idea_idx ON feedback (idea_id, created_at DESC);

CREATE TABLE IF NOT EXISTS runs (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  agent_id        uuid REFERENCES agents(id) ON DELETE SET NULL,
  idea_id         uuid REFERENCES ideas(id) ON DELETE SET NULL,
  build_id        uuid REFERENCES builds(id) ON DELETE SET NULL,
  kind            text NOT NULL CHECK (kind IN ('reflect','gather','debate','build','qa')),
  status          text NOT NULL DEFAULT 'running'
                  CHECK (status IN ('running','succeeded','failed','timeout','stopped')),
  exit_code       integer,
  log_path        text,
  summary         text,
  model           text,
  harness         text,
  profile         text,
  etho_session_id text,
  tokens          bigint,
  cost_usd        numeric(12,4),
  duration_ms     bigint,
  started_at      timestamptz NOT NULL DEFAULT now(),
  finished_at     timestamptz
);
CREATE INDEX IF NOT EXISTS runs_started_idx ON runs (started_at DESC);
CREATE INDEX IF NOT EXISTS runs_idea_idx ON runs (idea_id);

-- M2b (specbook-003): incremental rebuilds. A rebuild continues from its parent's workspace commit.
ALTER TABLE builds ADD COLUMN IF NOT EXISTS parent_build_id uuid REFERENCES builds(id) ON DELETE SET NULL;
ALTER TABLE builds ADD COLUMN IF NOT EXISTS trigger_comment_id uuid REFERENCES comments(id) ON DELETE SET NULL;
ALTER TABLE builds ADD COLUMN IF NOT EXISTS rebuild_instructions text;
ALTER TABLE builds ADD COLUMN IF NOT EXISTS trigger text NOT NULL DEFAULT 'manual';
DO $$ BEGIN
  ALTER TABLE builds ADD CONSTRAINT builds_trigger_check CHECK (trigger IN ('manual','rebuild','comment','agent'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
CREATE INDEX IF NOT EXISTS builds_parent_idx ON builds (parent_build_id) WHERE parent_build_id IS NOT NULL;

-- specbook-007: platform + resident agents (architecture.md §1A).
-- Residents are agents with role `resident`; ideas may be `proposed` by a resident before a human 👍.
ALTER TABLE agents DROP CONSTRAINT IF EXISTS agents_role_check;
ALTER TABLE agents ADD CONSTRAINT agents_role_check CHECK (role IN ('scout','critic','architect','builder','qa','resident'));
ALTER TABLE ideas DROP CONSTRAINT IF EXISTS ideas_status_check;
ALTER TABLE ideas ADD CONSTRAINT ideas_status_check
  CHECK (status IN ('proposed','captured','debating','shortlisted','building','live','graduated','archived'));
ALTER TABLE ideas ADD COLUMN IF NOT EXISTS owner_agent_id uuid REFERENCES agents(id) ON DELETE SET NULL;
ALTER TABLE ideas ADD COLUMN IF NOT EXISTS proposed_by_agent_id uuid REFERENCES agents(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS ideas_owner_idx ON ideas (owner_agent_id) WHERE owner_agent_id IS NOT NULL;
ALTER TABLE builds DROP CONSTRAINT IF EXISTS builds_trigger_check;
ALTER TABLE builds ADD CONSTRAINT builds_trigger_check CHECK (trigger IN ('manual','rebuild','comment','agent','release'));
ALTER TABLE runs DROP CONSTRAINT IF EXISTS runs_kind_check;
ALTER TABLE runs ADD CONSTRAINT runs_kind_check CHECK (kind IN ('reflect','gather','debate','build','qa','release'));

-- One bearer token per agent (or several during a rotation). Only the SHA-256 of the token is stored.
CREATE TABLE IF NOT EXISTS agent_tokens (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  agent_id     uuid NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  name         text NOT NULL DEFAULT '',
  token_hash   text NOT NULL UNIQUE,
  prefix       text NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz,
  revoked_at   timestamptz
);
CREATE INDEX IF NOT EXISTS agent_tokens_agent_idx ON agent_tokens (agent_id);

-- Every spec write is a revision; the current spec stays in ideas.spec_md.
CREATE TABLE IF NOT EXISTS spec_revisions (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  idea_id     uuid NOT NULL REFERENCES ideas(id) ON DELETE CASCADE,
  author_type text NOT NULL CHECK (author_type IN ('human','agent')),
  agent_id    uuid REFERENCES agents(id) ON DELETE SET NULL,
  body_md     text NOT NULL,
  note        text NOT NULL DEFAULT '',
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS spec_revisions_idea_idx ON spec_revisions (idea_id, created_at DESC);

-- An agent's inbox: things that happened on its ideas. The wake signal and its to-do list.
CREATE TABLE IF NOT EXISTS inbox_events (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  agent_id   uuid NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  idea_id    uuid REFERENCES ideas(id) ON DELETE CASCADE,
  kind       text NOT NULL CHECK (kind IN ('comment','mention','feedback','review','proposal_approved','owner_assigned')),
  ref        text,
  actor      text NOT NULL DEFAULT 'human',
  summary    text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  read_at    timestamptz
);
CREATE INDEX IF NOT EXISTS inbox_events_agent_idx ON inbox_events (agent_id, created_at DESC);
CREATE INDEX IF NOT EXISTS inbox_events_unread_idx ON inbox_events (agent_id) WHERE read_at IS NULL;

-- Audit of every write an agent makes through the agent API (comment, spec_update, release, propose, claim, unclaim).
CREATE TABLE IF NOT EXISTS agent_actions (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  agent_id   uuid REFERENCES agents(id) ON DELETE SET NULL,
  token_id   uuid REFERENCES agent_tokens(id) ON DELETE SET NULL,
  idea_id    uuid REFERENCES ideas(id) ON DELETE SET NULL,
  action     text NOT NULL,
  ref        text,
  detail     jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS agent_actions_agent_idx ON agent_actions (agent_id, created_at DESC);

-- specbook-008: resident runtime. A resident's wake is a `runs` row of kind `session`; `meta` holds the
-- trigger, the inbox events it was woken for, the failure class and the etho upload state.
ALTER TABLE runs DROP CONSTRAINT IF EXISTS runs_kind_check;
ALTER TABLE runs ADD CONSTRAINT runs_kind_check CHECK (kind IN ('reflect','gather','debate','build','qa','release','session'));
ALTER TABLE runs ADD COLUMN IF NOT EXISTS meta jsonb NOT NULL DEFAULT '{}';
CREATE INDEX IF NOT EXISTS runs_agent_kind_idx ON runs (agent_id, kind, started_at DESC);
