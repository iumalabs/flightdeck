import { resolveOrCreateRelease } from "../ingest/release-lookup.ts";
import { ISSUE_STATUSES } from "./list.ts";
import type { IssueStatus } from "./list.ts";

export const MAX_ISSUES_PER_CHANGE = 100;

export interface StatusChange {
  ids: string[];
  status: IssueStatus;
}

export function parseStatusChange(body: unknown): StatusChange | null {
  const { ids, status } = (body ?? {}) as Partial<StatusChange>;
  if (!Array.isArray(ids) || ids.length === 0 || ids.length > MAX_ISSUES_PER_CHANGE) return null;
  if (!ids.every((id) => typeof id === "string")) return null;
  if (!status || !ISSUE_STATUSES.includes(status)) return null;
  return { ids: [...new Set(ids)], status };
}

const ACTIONS: Record<IssueStatus, string> = {
  resolved: "issue.resolve",
  unresolved: "issue.unresolve",
  ignored: "issue.ignore",
};

// Sets the status of several issues and returns how many changed. Ids of another project, and
// issues that already have the status, are left alone. Statements work on the whole set, because D1
// limits the number of queries in one request.
export async function changeStatus(
  db: D1Database,
  projectId: string,
  actorSub: string,
  { ids, status }: StatusChange,
): Promise<number> {
  const { results } = await db
    .prepare(
      `SELECT id, (SELECT release FROM events WHERE events.issue_id = issues.id
                   ORDER BY received_at DESC LIMIT 1) AS release
       FROM issues
       WHERE project_id = ?1 AND status <> ?2 AND id IN (SELECT value FROM json_each(?3))`,
    )
    .bind(projectId, status, JSON.stringify(ids))
    .all<{ id: string; release: string | null }>();
  if (results.length === 0) return 0;

  // Same as resolving one issue: it is resolved in the release of its latest event.
  const releaseIds = new Map<string, string>();
  if (status === "resolved") {
    for (const release of new Set(results.map((row) => row.release))) {
      if (release) {
        releaseIds.set(release, (await resolveOrCreateRelease(db, projectId, release)).id);
      }
    }
  }
  const mode = status === "resolved" ? "exact" : null;
  const changes = JSON.stringify(results.map((row) => ({
    id: row.id,
    releaseId: releaseIds.get(row.release ?? "") ?? null,
  })));

  // The audit rows are written first, while the old status still tells which issues change.
  const [, updated] = await db.batch([
    db.prepare(
      `INSERT INTO audit_log (id, actor_sub, action, after_json)
       SELECT lower(hex(randomblob(16))), ?2, ?3,
         json_object('issueId', issues.id, 'mode', ?4, 'releaseId', json_extract(value, '$.releaseId'))
       FROM json_each(?1) JOIN issues ON issues.id = json_extract(value, '$.id')
       WHERE issues.status <> ?5`,
    ).bind(changes, actorSub, ACTIONS[status], mode, status),
    db.prepare(
      `UPDATE issues SET status = ?2, resolved_mode = ?3, resolved_release_id =
         (SELECT json_extract(value, '$.releaseId') FROM json_each(?1)
          WHERE json_extract(value, '$.id') = issues.id)
       WHERE status <> ?2 AND id IN (SELECT json_extract(value, '$.id') FROM json_each(?1))`,
    ).bind(changes, status, mode),
  ]);
  return updated.meta.changes ?? 0;
}
