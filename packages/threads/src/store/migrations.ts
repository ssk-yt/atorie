/**
 * The Companion's database schema, one numbered step per change (06 §3): each runs once, in
 * order, and `PRAGMA user_version` records the last one applied. Never edit a step once it has
 * shipped; add the next.
 */
export const MIGRATIONS: readonly string[] = [
  // 1: the tables of 06 §3.
  `
  CREATE TABLE sessions (
    thread_id       TEXT PRIMARY KEY,
    document_id     TEXT NOT NULL,
    cli             TEXT NOT NULL CHECK (cli IN ('claude', 'codex')),
    session_id      TEXT NOT NULL,
    cwd             TEXT NOT NULL,
    last_run_at     TEXT,
    last_focused_at TEXT,
    process_state   TEXT NOT NULL DEFAULT 'none'
      CHECK (process_state IN ('none', 'starting', 'warm', 'running'))
  );

  CREATE TABLE events (
    seq         INTEGER PRIMARY KEY AUTOINCREMENT,
    document_id TEXT NOT NULL,
    thread_id   TEXT,
    method      TEXT NOT NULL,
    params      TEXT NOT NULL,
    created_at  TEXT NOT NULL
  );
  CREATE INDEX events_document ON events (document_id, seq);

  CREATE TABLE permissions (
    request_id   TEXT PRIMARY KEY,
    thread_id    TEXT NOT NULL,
    tool_name    TEXT NOT NULL,
    input        TEXT NOT NULL,
    behavior     TEXT CHECK (behavior IN ('allow', 'deny', 'timeout')),
    remember     TEXT CHECK (remember IN ('once', 'thread')),
    requested_at TEXT NOT NULL,
    answered_at  TEXT
  );
  CREATE INDEX permissions_thread ON permissions (thread_id, requested_at);

  CREATE TABLE remembered (
    thread_id  TEXT NOT NULL,
    tool_name  TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (thread_id, tool_name)
  );

  CREATE TABLE blobs (
    sha256     TEXT PRIMARY KEY,
    media_type TEXT NOT NULL,
    bytes      INTEGER NOT NULL,
    uploaded   INTEGER NOT NULL DEFAULT 0,
    pinned     INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    used_at    TEXT NOT NULL
  );
  CREATE INDEX blobs_used ON blobs (pinned, used_at);

  CREATE TABLE local_inbox (
    id          TEXT PRIMARY KEY,
    document_id TEXT NOT NULL,
    kind        TEXT NOT NULL CHECK (kind IN ('permission', 'complete')),
    thread_id   TEXT NOT NULL,
    line_uuid   TEXT,
    excerpt     TEXT NOT NULL,
    created_at  TEXT NOT NULL,
    read_at     TEXT
  );
  CREATE INDEX local_inbox_created ON local_inbox (created_at);

  CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  `,
  // 2: any CLI's sessions; the threads' protocol says which there are.
  `
  CREATE TABLE sessions_2 (
    thread_id       TEXT PRIMARY KEY,
    document_id     TEXT NOT NULL,
    cli             TEXT NOT NULL,
    session_id      TEXT NOT NULL,
    cwd             TEXT NOT NULL,
    last_run_at     TEXT,
    last_focused_at TEXT,
    process_state   TEXT NOT NULL DEFAULT 'none'
      CHECK (process_state IN ('none', 'starting', 'warm', 'running'))
  );
  INSERT INTO sessions_2
    SELECT thread_id, document_id, cli, session_id, cwd, last_run_at, last_focused_at, process_state
    FROM sessions;
  DROP TABLE sessions;
  ALTER TABLE sessions_2 RENAME TO sessions;
  `,
  // 3: the runs whose end is not in their threads yet, for the next start to settle.
  `
  CREATE TABLE unsettled_runs (
    run_id      TEXT PRIMARY KEY,
    thread_id   TEXT NOT NULL,
    document_id TEXT NOT NULL,
    started_at  TEXT NOT NULL
  );
  `,
  // 4: each thread's last run from before the table above, as the event log has it: one the app was
  // closed on still holds its thread's lock, and this machine would take it for another's.
  `
  INSERT OR IGNORE INTO unsettled_runs (run_id, thread_id, document_id, started_at)
    SELECT json_extract(params, '$.runId'), thread_id, document_id, created_at
    FROM events
    WHERE seq IN (
        SELECT MAX(seq) FROM events
        WHERE method = 'run.started' AND thread_id IS NOT NULL GROUP BY thread_id
      )
      AND json_extract(params, '$.runId') IS NOT NULL;
  `
]
