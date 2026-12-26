// Release health aggregation — research.md §5-6 (specs/005-releases). Folds "session"/"sessions"
// envelope items into daily (project, release, environment) counters, never one row per session.

export interface SessionOutcome {
  release: string;
  environment: string;
  date: string; // YYYY-MM-DD (UTC)
  status: "exited" | "crashed" | "errored" | "abnormal";
  did: string | null;
  count: number; // sessions this outcome stands for: 1, or a pre-aggregated bucket's own total
  sid?: string; // absent for a pre-aggregated bucket
  isUpdate?: boolean; // the session itself was already counted when its `init` item arrived
}

interface RawSingleSession {
  sid?: string;
  init?: boolean;
  did?: string;
  status?: string;
  errors?: number;
  attrs?: { release?: string; environment?: string };
  started?: string;
}

interface RawSessionAggregate {
  started: string;
  exited?: number;
  errored?: number;
  crashed?: number;
  abnormal?: number;
  unhandled?: number;
}

interface RawSessionsBatch {
  attrs?: { release?: string; environment?: string };
  aggregates?: RawSessionAggregate[];
}

const MAX_SID_LENGTH = 64;

function toDateOnly(isoOrEpoch: string | undefined): string {
  const d = isoOrEpoch ? new Date(isoOrEpoch) : new Date(NaN);
  return Number.isNaN(d.getTime()) ? "unknown" : d.toISOString().slice(0, 10);
}

// A "session" item carries one real session, with its own `did` — the only shape distinct-user
// tracking (research.md §6) can actually observe, since a pre-aggregated "sessions" batch has
// already given up per-session identity by the time it reaches the server (a real protocol
// consequence, not an implementation gap: Sentry's own server-mode SDK guidance is to
// pre-aggregate specifically to avoid per-session request volume, which inherently discards
// individual `did`s for that batch).
//
// Browser SDKs report a session with an uncaught error as "unhandled" since version 11, and as
// "crashed" before it. Both count as crashed (issue #224).
function extractFromSingleSession(payload: RawSingleSession): SessionOutcome[] {
  const release = payload.attrs?.release;
  const environment = payload.attrs?.environment ?? "production";
  if (!release || !payload.status) return [];

  const status = payload.status === "ok" || payload.status === "exited"
    ? "exited"
    : payload.status === "crashed" || payload.status === "unhandled"
    ? "crashed"
    : (payload.errors ?? 0) > 0
    ? "errored"
    : "abnormal";

  const isUpdate = payload.init !== true;
  if (isUpdate && status !== "crashed" && status !== "errored") return [];

  return [{
    release,
    environment,
    date: toDateOnly(payload.started),
    status,
    did: payload.did ?? null,
    count: 1,
    sid: typeof payload.sid === "string" ? payload.sid.slice(0, MAX_SID_LENGTH) : undefined,
    isUpdate,
  }];
}

// Aggregate counts come from the client, so they are carried as numbers — never expanded into one
// object per session, which would let a tiny payload allocate an arbitrary amount of memory.
const MAX_AGGREGATES = 1_000;
const MAX_AGGREGATE_COUNT = 1_000_000;

function toCount(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return 0;
  return Math.min(Math.floor(value), MAX_AGGREGATE_COUNT);
}

function extractFromSessionsBatch(payload: RawSessionsBatch): SessionOutcome[] {
  const release = payload.attrs?.release;
  const environment = payload.attrs?.environment ?? "production";
  if (!release) return [];

  const outcomes: SessionOutcome[] = [];
  for (const bucket of (payload.aggregates ?? []).slice(0, MAX_AGGREGATES)) {
    const date = toDateOnly(bucket.started);
    for (const status of ["exited", "errored", "crashed", "abnormal"] as const) {
      const count = toCount(bucket[status]) +
        (status === "crashed" ? toCount(bucket.unhandled) : 0);
      if (count > 0) outcomes.push({ release, environment, date, status, did: null, count });
    }
  }
  return outcomes;
}

export function extractSessionOutcomes(
  itemType: "session" | "sessions",
  payload: Record<string, unknown>,
): SessionOutcome[] {
  return itemType === "session"
    ? extractFromSingleSession(payload as RawSingleSession)
    : extractFromSessionsBatch(payload as RawSessionsBatch);
}

export interface DailyCounters {
  sessionsTotal: number;
  sessionsCrashed: number;
  sessionsErrored: number;
}

// Folds a flat list of outcomes into per-(release, environment, date) daily counters — the shape
// written via UPSERT into release_health (data-model.md), never one row per session.
export function foldOutcomesIntoCounters(
  outcomes: SessionOutcome[],
): Map<string, DailyCounters & { release: string; environment: string; date: string }> {
  const buckets = new Map<
    string,
    DailyCounters & { release: string; environment: string; date: string }
  >();
  for (const outcome of outcomes) {
    const key = `${outcome.release}|${outcome.environment}|${outcome.date}`;
    const bucket = buckets.get(key) ?? {
      release: outcome.release,
      environment: outcome.environment,
      date: outcome.date,
      sessionsTotal: 0,
      sessionsCrashed: 0,
      sessionsErrored: 0,
    };
    if (!outcome.isUpdate) bucket.sessionsTotal += outcome.count;
    if (outcome.status === "crashed") bucket.sessionsCrashed += outcome.count;
    else if (outcome.status === "errored") bucket.sessionsErrored += outcome.count;
    buckets.set(key, bucket);
  }
  return buckets;
}

// null (not 0) when there's no data yet — spec FR-006's "honest no-data state, not a misleading
// figure" requirement. Standard crash-free rate definition (research.md's Assumptions): the share
// of sessions/users that did NOT crash.
export function computeCrashFreeRate(total: number, crashed: number): number | null {
  if (total <= 0) return null;
  // A crash can arrive without the item that started its session.
  return Math.max(0, ((total - crashed) / total) * 100);
}

// specs/005-releases research.md §6: distinct-user tracking is capped at 10,000 rows per
// (project, release, environment, date) bucket — a pure predicate, checked against the bucket's
// CURRENT row count before every insert attempt.
export const RELEASE_HEALTH_USERS_CAP = 10_000;

export function shouldTrackDistinctUser(currentBucketCount: number): boolean {
  return currentBucketCount < RELEASE_HEALTH_USERS_CAP;
}
