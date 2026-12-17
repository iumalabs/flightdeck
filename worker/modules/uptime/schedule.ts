import { runCheck } from "./evaluate.ts";

interface Env {
  DB: D1Database;
}

interface DueCheckRow {
  id: string;
  interval_seconds: number;
}

// One check can take up to its own 10s timeout, so running every project's checks one after another
// would not fit in a minute once a few targets are down. Workers allows six concurrent outbound
// connections per invocation; five leaves one free.
const CONCURRENCY = 5;

const MINUTE_MS = 60_000;

// The minute this tick stands for, in the format SQLite's datetime() produces. Scheduling from the
// nominal tick rather than from the moment a check finished is what keeps the cadence exact: a
// next_run_at derived from the finish time always lands a fraction of a second after the following
// tick, which then skips it — doubling a 60s interval (issue #145).
export function tickTime(scheduledTimeMs: number): string {
  const tick = new Date(Math.floor(scheduledTimeMs / MINUTE_MS) * MINUTE_MS);
  return tick.toISOString().slice(0, 19).replace("T", " ");
}

// specs/006-uptime-monitoring research.md §3 — runs every check whose schedule has come due via
// runCheck(), the same evaluation the interactive trigger route uses (constitution Principle V).
export async function runDueUptimeChecks(
  env: Env,
  scheduledTimeMs: number,
  run: typeof runCheck = runCheck,
): Promise<void> {
  const tick = tickTime(scheduledTimeMs);
  // A check created during this very minute has a next_run_at slightly past the tick; it simply
  // starts on the next one.
  const { results } = await env.DB
    .prepare(`SELECT id, interval_seconds FROM checks WHERE next_run_at <= ?1`)
    .bind(tick)
    .all<DueCheckRow>();
  const due = results ?? [];
  if (due.length === 0) return;

  // Advanced before running, so a check that throws or outlives this minute is neither retried in
  // a tight loop nor picked up twice by the next tick.
  await env.DB.batch(
    due.map((row) =>
      env.DB
        .prepare(
          `UPDATE checks SET next_run_at = datetime(?2, '+' || ?3 || ' seconds') WHERE id = ?1`,
        )
        .bind(row.id, tick, row.interval_seconds)
    ),
  );

  for (let i = 0; i < due.length; i += CONCURRENCY) {
    const chunk = due.slice(i, i + CONCURRENCY);
    const outcomes = await Promise.allSettled(chunk.map((row) => run(env, row.id, "scheduled")));
    outcomes.forEach((outcome, index) => {
      if (outcome.status === "rejected") {
        console.error(`uptime: scheduled check ${chunk[index].id} failed`, outcome.reason);
      }
    });
  }
}
