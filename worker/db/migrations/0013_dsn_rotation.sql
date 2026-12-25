-- issue #192 — the key being replaced. It keeps working next to dsn_public_key until it is revoked,
-- so apps can move to the new DSN without losing events. NULL when no replacement is in progress.
ALTER TABLE projects ADD COLUMN dsn_previous_public_key TEXT;
