-- A repository can be connected without the GitHub App (issue #257): links to GitHub only need its
-- owner and name. SQLite cannot drop NOT NULL from a column, so the table is copied.
CREATE TABLE repository_connections_new (
  project_id INTEGER PRIMARY KEY REFERENCES projects(id),
  owner TEXT NOT NULL,
  repo TEXT NOT NULL,
  installation_id TEXT,
  connected_at TEXT NOT NULL DEFAULT (datetime('now'))
);
INSERT INTO repository_connections_new (project_id, owner, repo, installation_id, connected_at)
SELECT project_id, owner, repo, installation_id, connected_at FROM repository_connections;
DROP TABLE repository_connections;
ALTER TABLE repository_connections_new RENAME TO repository_connections;
