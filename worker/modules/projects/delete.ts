import { chunkPrefix } from "../releases/chunks.ts";
import { revokeExportToken } from "../logs/r2-provision.ts";

export interface DeleteProjectEnv {
  DB: D1Database;
  SOURCE_MAPS: R2Bucket;
  LOGS: R2Bucket;
  CF_ACCOUNT_ID: string;
  CLOUDFLARE_R2_ADMIN_TOKEN: string;
}

// Children before parents: D1 enforces foreign keys. tests/unit/project-delete.test.ts fails when a
// table that belongs to a project is missing here.
const DELETE_STATEMENTS = [
  `DELETE FROM check_runs WHERE check_id IN (SELECT id FROM checks WHERE project_id = ?1)`,
  `DELETE FROM incidents WHERE check_id IN (SELECT id FROM checks WHERE project_id = ?1)`,
  `DELETE FROM checks WHERE project_id = ?1`,
  `DELETE FROM feedback WHERE project_id = ?1`,
  `DELETE FROM events WHERE project_id = ?1`,
  `DELETE FROM github_issues WHERE issue_id IN (SELECT id FROM issues WHERE project_id = ?1)`,
  `DELETE FROM issues WHERE project_id = ?1`,
  `DELETE FROM transactions WHERE project_id = ?1`,
  `DELETE FROM span_batches WHERE project_id = ?1`,
  `DELETE FROM log_batches_fts
   WHERE batch_id IN (SELECT id FROM log_batches WHERE project_id = ?1)`,
  `DELETE FROM log_batch_traces
   WHERE batch_id IN (SELECT id FROM log_batches WHERE project_id = ?1)`,
  `DELETE FROM log_batches WHERE project_id = ?1`,
  `DELETE FROM source_maps WHERE project_id = ?1`,
  `DELETE FROM release_health WHERE project_id = ?1`,
  `DELETE FROM release_health_users WHERE project_id = ?1`,
  `DELETE FROM crashed_sessions WHERE project_id = ?1`,
  `DELETE FROM release_commits
   WHERE release_id IN (SELECT id FROM releases WHERE project_id = ?1)`,
  `DELETE FROM deploys WHERE release_id IN (SELECT id FROM releases WHERE project_id = ?1)`,
  `DELETE FROM releases WHERE project_id = ?1`,
  `DELETE FROM api_tokens WHERE project_id = ?1`,
  `DELETE FROM log_export_tokens WHERE project_id = ?1`,
  `DELETE FROM repository_connections WHERE project_id = ?1`,
  `DELETE FROM telegram_chats WHERE project_id = ?1`,
  `DELETE FROM projects WHERE id = ?1`,
];

async function deleteObjects(bucket: R2Bucket, prefix: string): Promise<void> {
  let cursor: string | undefined;
  do {
    const page = await bucket.list({ prefix, cursor });
    if (page.objects.length > 0) await bucket.delete(page.objects.map((object) => object.key));
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
}

export type DeleteProjectResult = "deleted" | "not-found" | "export-not-revoked";

// The database goes last, so a failure before it leaves the project in place to be deleted again.
export async function deleteProject(
  env: DeleteProjectEnv,
  projectId: string,
  actorSub: string,
): Promise<DeleteProjectResult> {
  const project = await env.DB
    .prepare(
      `SELECT name, (SELECT token_id FROM log_export_tokens WHERE project_id = ?1) AS tokenId
       FROM projects WHERE id = ?1`,
    )
    .bind(projectId)
    .first<{ name: string; tokenId: string | null }>();
  if (!project) return "not-found";

  // Without its row, a token that still works could no longer be found or revoked from here.
  if (
    project.tokenId &&
    !await revokeExportToken(env.CF_ACCOUNT_ID, env.CLOUDFLARE_R2_ADMIN_TOKEN, project.tokenId)
  ) {
    return "export-not-revoked";
  }

  // Object keys start with the project id in both buckets, except those of unfinished uploads.
  await deleteObjects(env.LOGS, `${projectId}/`);
  await deleteObjects(env.SOURCE_MAPS, `${projectId}/`);
  await deleteObjects(env.SOURCE_MAPS, chunkPrefix(projectId));

  await env.DB.batch([
    ...DELETE_STATEMENTS.map((sql) => env.DB.prepare(sql).bind(projectId)),
    env.DB
      .prepare(`INSERT INTO audit_log (id, actor_sub, action, before_json) VALUES (?1, ?2, ?3, ?4)`)
      .bind(
        crypto.randomUUID(),
        actorSub,
        "project.delete",
        JSON.stringify({ projectId, name: project.name }),
      ),
  ]);
  return "deleted";
}
