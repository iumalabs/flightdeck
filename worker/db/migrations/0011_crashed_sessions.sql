-- Ids of crashed sessions, so one the SDK reports twice counts once (issue #163). Crashes only, not
-- every session, and pruned after a few days: a repeat follows soon after the crash.
CREATE TABLE crashed_sessions (
  project_id INTEGER NOT NULL REFERENCES projects(id),
  sid TEXT NOT NULL,
  received_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (project_id, sid)
);
CREATE INDEX idx_crashed_sessions_received_at ON crashed_sessions (received_at);
