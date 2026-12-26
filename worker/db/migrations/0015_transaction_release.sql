-- The version and environment that produced a transaction, as the SDK sent them (issue #231). Both
-- are missing in older rows and when the SDK does not set them. `release` is the version string, not
-- a reference: a transaction does not create a release.
ALTER TABLE transactions ADD COLUMN release TEXT;
ALTER TABLE transactions ADD COLUMN environment TEXT;
CREATE INDEX idx_transactions_project_release ON transactions (project_id, release, started_at);
