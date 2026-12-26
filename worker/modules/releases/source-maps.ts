import { hexDigest } from "./chunks.ts";

// Workers open at most six connections at once.
const PARALLEL_WRITES = 6;

export interface SourceMapUpload {
  /** The JavaScript file that the map belongs to: a URL, or "~/" and a path for any origin. */
  name: string;
  read: () => Uint8Array;
}

/** Stores source maps for a release. A map that the release already has under that name is replaced. */
export async function storeSourceMaps(
  env: { DB: D1Database; SOURCE_MAPS: R2Bucket },
  target: { projectId: string; releaseId: string; version: string; actorSub: string },
  maps: SourceMapUpload[],
): Promise<string[]> {
  const rows: { id: string; name: string; key: string }[] = [];
  for (let i = 0; i < maps.length; i += PARALLEL_WRITES) {
    rows.push(
      ...await Promise.all(
        maps.slice(i, i + PARALLEL_WRITES).map(async (map) => {
          const hash = await hexDigest("SHA-256", new TextEncoder().encode(map.name));
          const key = `${target.projectId}/${target.version}/${hash}`;
          await env.SOURCE_MAPS.put(key, map.read());
          return { id: crypto.randomUUID(), name: map.name, key };
        }),
      ),
    );
  }

  const json = JSON.stringify(rows);
  await env.DB.batch([
    env.DB
      .prepare(
        `DELETE FROM source_maps WHERE release_id = ?1 AND minified_path_pattern IN
           (SELECT json_extract(value, '$.name') FROM json_each(?2))`,
      )
      .bind(target.releaseId, json),
    env.DB
      .prepare(
        `INSERT INTO source_maps (id, project_id, release_id, minified_path_pattern, r2_object_key)
         SELECT json_extract(value, '$.id'), ?1, ?2, json_extract(value, '$.name'),
                json_extract(value, '$.key')
         FROM json_each(?3)`,
      )
      .bind(target.projectId, target.releaseId, json),
    env.DB
      .prepare(`INSERT INTO audit_log (id, actor_sub, action, after_json) VALUES (?1, ?2, ?3, ?4)`)
      .bind(
        crypto.randomUUID(),
        target.actorSub,
        "release.upload_sourcemap",
        JSON.stringify({
          projectId: target.projectId,
          version: target.version,
          sourceMaps: rows.length,
        }),
      ),
  ]);
  return rows.map((row) => row.id);
}
