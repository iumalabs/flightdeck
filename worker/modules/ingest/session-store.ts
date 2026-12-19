import {
  foldOutcomesIntoCounters,
  type SessionOutcome,
  shouldTrackDistinctUser,
} from "./release-health.ts";
import { resolveOrCreateRelease } from "./release-lookup.ts";

// A real aggregate covers a flush interval, i.e. one or two calendar days.
const MAX_SESSION_BUCKETS = 10;

// The browser SDK sends a crashed session twice: at the crash, and again when the page moves on
// (issue #163). Only the first report of a session id may count.
async function isRepeatedCrash(
  db: D1Database,
  projectId: string,
  outcome: SessionOutcome,
): Promise<boolean> {
  if (outcome.status !== "crashed" || !outcome.sid) return false;
  const inserted = await db
    .prepare(
      `INSERT INTO crashed_sessions (project_id, sid) VALUES (?1, ?2) ON CONFLICT DO NOTHING`,
    )
    .bind(projectId, outcome.sid)
    .run();
  return (inserted.meta.changes ?? 0) === 0;
}

export async function recordSessions(
  db: D1Database,
  projectId: string,
  outcomes: SessionOutcome[],
): Promise<void> {
  const counted: SessionOutcome[] = [];
  for (const outcome of outcomes) {
    if (!await isRepeatedCrash(db, projectId, outcome)) counted.push(outcome);
  }

  const buckets = foldOutcomesIntoCounters(counted);

  for (const bucket of [...buckets.values()].slice(0, MAX_SESSION_BUCKETS)) {
    const release = await resolveOrCreateRelease(db, projectId, bucket.release);
    await db
      .prepare(
        `INSERT INTO release_health
           (project_id, release_id, environment, date, sessions_total, sessions_crashed, sessions_errored)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
         ON CONFLICT(project_id, release_id, environment, date) DO UPDATE SET
           sessions_total = sessions_total + ?5,
           sessions_crashed = sessions_crashed + ?6,
           sessions_errored = sessions_errored + ?7`,
      )
      .bind(
        projectId,
        release.id,
        bucket.environment,
        bucket.date,
        bucket.sessionsTotal,
        bucket.sessionsCrashed,
        bucket.sessionsErrored,
      )
      .run();
  }

  // Distinct-user tracking (research.md §6) — only "session" (singular) items carry a `did`;
  // capped per (project, release, environment, date) bucket, checked before each insert.
  for (const outcome of counted) {
    if (!outcome.did) continue;
    const release = await resolveOrCreateRelease(db, projectId, outcome.release);
    const { count } = await db
      .prepare(
        `SELECT COUNT(*) as count FROM release_health_users
         WHERE project_id = ?1 AND release_id = ?2 AND environment = ?3 AND date = ?4`,
      )
      .bind(projectId, release.id, outcome.environment, outcome.date)
      .first<{ count: number }>() ?? { count: 0 };
    if (!shouldTrackDistinctUser(count)) continue;

    await db
      .prepare(
        `INSERT INTO release_health_users (project_id, release_id, environment, date, did, crashed)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)
         ON CONFLICT(project_id, release_id, environment, date, did) DO UPDATE SET
           crashed = MAX(crashed, ?6)`,
      )
      .bind(
        projectId,
        release.id,
        outcome.environment,
        outcome.date,
        outcome.did,
        outcome.status === "crashed" ? 1 : 0,
      )
      .run();
  }
}
