-- The GitHub issue that was created for an issue (issue #251), at most one. The row exists without a
-- number while GitHub is being asked, so that two people cannot create the same issue twice.
CREATE TABLE github_issues (
  issue_id TEXT PRIMARY KEY REFERENCES issues(id),
  owner TEXT NOT NULL,
  repo TEXT NOT NULL,
  number INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
