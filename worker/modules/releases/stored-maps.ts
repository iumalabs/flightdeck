// The stored source maps of a project, for Settings → Integrations (issue #240). Maps are kept until
// their release or project is deleted, and maps stored by debug id have no release at all, so this
// is the only way to see what they take up and to delete the ones nobody runs any more.
//
// Maps are listed by upload: one sentry-cli upload, or one file uploaded in Settings, stores all
// its rows in one statement, so they share the release and the time of the upload.

// Maps stored before their size was recorded get it from R2 when they are listed. Bounded, so a
// project with many such maps fills them in over a few visits instead of in one long request.
const SIZE_LOOKUPS_PER_REQUEST = 100;
// Workers open at most six connections at once.
const PARALLEL_LOOKUPS = 6;
// R2 deletes at most 1000 keys in one call.
const R2_DELETE_LIMIT = 1_000;

export interface SourceMapUpload {
  /** null for maps stored by debug id without a release. */
  releaseId: string | null;
  release: string | null;
  uploadedAt: string;
  files: number;
  /** null while the size of some of its maps is still unknown. */
  bytes: number | null;
}

interface MapRow {
  id: string;
  r2_object_key: string;
  size_bytes: number | null;
}

async function fillMissingSizes(db: D1Database, bucket: R2Bucket, projectId: string) {
  const { results } = await db
    .prepare(
      `SELECT id, r2_object_key, size_bytes FROM source_maps
       WHERE project_id = ?1 AND size_bytes IS NULL LIMIT ?2`,
    )
    .bind(projectId, SIZE_LOOKUPS_PER_REQUEST)
    .all<MapRow>();
  const rows = results ?? [];
  const sizes: { id: string; size: number }[] = [];
  for (let i = 0; i < rows.length; i += PARALLEL_LOOKUPS) {
    const found = await Promise.all(
      rows.slice(i, i + PARALLEL_LOOKUPS).map(async (row) => {
        const object = await bucket.head(row.r2_object_key);
        // A row whose object is gone takes up nothing.
        return { id: row.id, size: object?.size ?? 0 };
      }),
    );
    sizes.push(...found);
  }
  if (sizes.length === 0) return;
  await db
    .prepare(
      `UPDATE source_maps SET size_bytes = (
         SELECT json_extract(value, '$.size') FROM json_each(?1)
         WHERE json_extract(value, '$.id') = source_maps.id)
       WHERE id IN (SELECT json_extract(value, '$.id') FROM json_each(?1))`,
    )
    .bind(JSON.stringify(sizes))
    .run();
}

/** Every upload of the project, newest first. */
export async function listSourceMapUploads(
  db: D1Database,
  bucket: R2Bucket,
  projectId: string,
): Promise<SourceMapUpload[]> {
  await fillMissingSizes(db, bucket, projectId);
  const { results } = await db
    .prepare(
      `SELECT sm.release_id, r.version, sm.uploaded_at, COUNT(*) AS files,
              CASE WHEN COUNT(sm.size_bytes) = COUNT(*) THEN SUM(sm.size_bytes) END AS bytes
       FROM source_maps sm LEFT JOIN releases r ON r.id = sm.release_id
       WHERE sm.project_id = ?1
       GROUP BY sm.release_id, sm.uploaded_at
       ORDER BY sm.uploaded_at DESC, r.version`,
    )
    .bind(projectId)
    .all<{
      release_id: string | null;
      version: string | null;
      uploaded_at: string;
      files: number;
      bytes: number | null;
    }>();
  return (results ?? []).map((row) => ({
    releaseId: row.release_id,
    release: row.version,
    uploadedAt: row.uploaded_at,
    files: row.files,
    bytes: row.bytes,
  }));
}

/** Deletes the maps of one upload. Returns how many were deleted. */
export async function deleteSourceMapUpload(
  db: D1Database,
  bucket: R2Bucket,
  target: { projectId: string; releaseId: string | null; uploadedAt: string; actorSub: string },
): Promise<number> {
  const { projectId, releaseId, uploadedAt } = target;
  const { results } = await db
    .prepare(
      `SELECT id, r2_object_key, size_bytes FROM source_maps
       WHERE project_id = ?1 AND release_id IS ?2 AND uploaded_at = ?3`,
    )
    .bind(projectId, releaseId, uploadedAt)
    .all<MapRow>();
  const rows = results ?? [];
  if (rows.length === 0) return 0;

  const ids = JSON.stringify(rows.map((row) => row.id));
  const [, , remaining] = await db.batch([
    db
      .prepare(`DELETE FROM source_maps WHERE id IN (SELECT value FROM json_each(?1))`)
      .bind(ids),
    db
      .prepare(`INSERT INTO audit_log (id, actor_sub, action, before_json) VALUES (?1, ?2, ?3, ?4)`)
      .bind(
        crypto.randomUUID(),
        target.actorSub,
        "source_map.delete_upload",
        JSON.stringify({ projectId, releaseId, uploadedAt, sourceMaps: rows.length }),
      ),
    // An object stays while another row still points at it: the Settings upload reuses the key of
    // a release and path, and keeps the older row.
    db
      .prepare(
        `SELECT DISTINCT r2_object_key FROM source_maps
         WHERE r2_object_key IN (SELECT value FROM json_each(?1))`,
      )
      .bind(JSON.stringify(rows.map((row) => row.r2_object_key))),
  ]);

  const kept = new Set(
    ((remaining?.results ?? []) as { r2_object_key: string }[]).map((row) => row.r2_object_key),
  );
  const keys = [...new Set(rows.map((row) => row.r2_object_key))].filter((key) => !kept.has(key));
  for (let i = 0; i < keys.length; i += R2_DELETE_LIMIT) {
    await bucket.delete(keys.slice(i, i + R2_DELETE_LIMIT));
  }
  return rows.length;
}
