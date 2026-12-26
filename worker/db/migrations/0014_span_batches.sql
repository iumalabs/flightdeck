-- Spans that SDKs with span streaming send apart from the root span of their trace segment (issue
-- #225). Spans that arrive together with the root span are part of its `transactions` row.
-- `segment_id` is the id of that root span and equals `transactions.sdk_event_id`.
CREATE TABLE span_batches (
  id TEXT PRIMARY KEY,
  project_id INTEGER NOT NULL REFERENCES projects(id),
  trace_id TEXT NOT NULL,
  segment_id TEXT NOT NULL,
  spans_json TEXT NOT NULL,
  received_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_span_batches_segment ON span_batches (project_id, segment_id);
CREATE INDEX idx_span_batches_received_at ON span_batches (received_at);
