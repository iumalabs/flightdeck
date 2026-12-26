-- Source maps can be found by the debug id that sentry-cli puts into a JavaScript file and its map
-- (issue #234). Such a map does not need a release. SQLite cannot drop NOT NULL from a column, so
-- the table is copied, in rowid order: the newest map of a file wins.
CREATE TABLE source_maps_new (
  id TEXT PRIMARY KEY,
  project_id INTEGER NOT NULL,
  release_id TEXT REFERENCES releases(id),
  minified_path_pattern TEXT NOT NULL,
  r2_object_key TEXT NOT NULL,
  uploaded_at TEXT NOT NULL DEFAULT (datetime('now')),
  debug_id TEXT
);
INSERT INTO source_maps_new
  (id, project_id, release_id, minified_path_pattern, r2_object_key, uploaded_at)
SELECT id, project_id, release_id, minified_path_pattern, r2_object_key, uploaded_at
FROM source_maps ORDER BY rowid;
DROP TABLE source_maps;
ALTER TABLE source_maps_new RENAME TO source_maps;
CREATE INDEX idx_source_maps_release ON source_maps (release_id);
CREATE INDEX idx_source_maps_debug_id ON source_maps (project_id, debug_id)
  WHERE debug_id IS NOT NULL;
