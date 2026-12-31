import { hexDigest } from "./chunks.ts";

// Workers open at most six connections at once.
const PARALLEL_WRITES = 6;

export interface SourceMapUpload {
  /** The JavaScript file that the map belongs to: a URL, or "~/" and a path for any origin. */
  name: string;
  debugId?: string | null;
  read: () => Uint8Array;
}

/**
 * Stores source maps, for a release or, when they have debug ids, without one. A map replaces the one
 * with its debug id, or without an id the one with its name: files of the same name from different
 * builds, or from a client and a server, have different ids and are all kept.
 */
export async function storeSourceMaps(
  env: { DB: D1Database; SOURCE_MAPS: R2Bucket },
  target: { projectId: string; release: { id: string; version: string } | null; actorSub: string },
  maps: SourceMapUpload[],
): Promise<string[]> {
  const releaseId = target.release?.id ?? null;
  // No release has an empty name, so the keys of maps without a release are their own.
  const prefix = `${target.projectId}/${target.release?.version ?? ""}`;
  const rows: { id: string; name: string; key: string; debugId: string | null; size: number }[] =
    [];
  for (let i = 0; i < maps.length; i += PARALLEL_WRITES) {
    rows.push(
      ...await Promise.all(
        maps.slice(i, i + PARALLEL_WRITES).map(async (map) => {
          const debugId = map.debugId ?? null;
          const key = `${prefix}/${
            debugId ?? await hexDigest("SHA-256", new TextEncoder().encode(map.name))
          }`;
          const data = map.read();
          await env.SOURCE_MAPS.put(key, data);
          return { id: crypto.randomUUID(), name: map.name, key, debugId, size: data.byteLength };
        }),
      ),
    );
  }

  const json = JSON.stringify(rows);
  await env.DB.batch([
    env.DB
      .prepare(
        `DELETE FROM source_maps
         WHERE project_id = ?1 AND release_id IS ?2 AND r2_object_key IN
           (SELECT json_extract(value, '$.key') FROM json_each(?3))`,
      )
      .bind(target.projectId, releaseId, json),
    env.DB
      .prepare(
        `INSERT INTO source_maps (id, project_id, release_id, minified_path_pattern, r2_object_key,
                                  debug_id, size_bytes)
         SELECT json_extract(value, '$.id'), ?1, ?2, json_extract(value, '$.name'),
                json_extract(value, '$.key'), json_extract(value, '$.debugId'),
                json_extract(value, '$.size')
         FROM json_each(?3)`,
      )
      .bind(target.projectId, releaseId, json),
    env.DB
      .prepare(`INSERT INTO audit_log (id, actor_sub, action, after_json) VALUES (?1, ?2, ?3, ?4)`)
      .bind(
        crypto.randomUUID(),
        target.actorSub,
        "release.upload_sourcemap",
        JSON.stringify({
          projectId: target.projectId,
          version: target.release?.version ?? null,
          sourceMaps: rows.length,
        }),
      ),
  ]);
  return rows.map((row) => row.id);
}
