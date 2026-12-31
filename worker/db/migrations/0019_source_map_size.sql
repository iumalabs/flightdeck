-- The size of a stored source map, so Settings can show what the maps take up (issue #240). Maps
-- uploaded before this have none; the list reads their size from R2 once and stores it.
ALTER TABLE source_maps ADD COLUMN size_bytes INTEGER;
