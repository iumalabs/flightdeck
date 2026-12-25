import { fillTrend, loadTrends } from "./trend.ts";
import type { TrendPoint } from "./trend.ts";

export const ISSUE_STATUSES = ["unresolved", "resolved", "ignored"] as const;
export type IssueStatus = typeof ISSUE_STATUSES[number];

const DEFAULT_LIMIT = 50;
export const MAX_LIMIT = 500;

const SORT_SQL = {
  recent: "last_seen DESC",
  events: "event_count DESC, last_seen DESC",
  new: "first_seen DESC",
} as const;

export interface IssueFilter {
  status: IssueStatus | "all";
  search: string;
  environment: string;
  sort: keyof typeof SORT_SQL;
  limit: number;
}

// Anything unknown falls back to its default, as an unknown `status` always has.
export function parseFilter(query: (name: string) => string | undefined): IssueFilter {
  const status = query("status") as IssueFilter["status"];
  const sort = query("sort") ?? "";
  const limit = Number(query("limit"));
  return {
    status: status === "all" || ISSUE_STATUSES.includes(status) ? status : "unresolved",
    search: (query("q") ?? "").trim().slice(0, 200),
    environment: query("environment") ?? "",
    sort: Object.hasOwn(SORT_SQL, sort) ? sort as IssueFilter["sort"] : "recent",
    limit: Number.isInteger(limit) && limit > 0 ? Math.min(limit, MAX_LIMIT) : DEFAULT_LIMIT,
  };
}

interface IssueListRow {
  id: string;
  title: string;
  culprit: string | null;
  level: string;
  event_count: number;
  first_seen: string;
  last_seen: string;
  status: string;
  resolved_mode: string | null;
  environment: string | null;
  total: number;
}

export interface IssueListItem {
  id: string;
  title: string;
  culprit: string | null;
  level: string;
  eventCount: number;
  firstSeen: string;
  lastSeen: string;
  status: string;
  regressed: boolean;
  environment: string | null;
  trend: TrendPoint[];
}

export interface IssuePage {
  issues: IssueListItem[];
  /** Matching issues, including those past the limit. */
  total: number;
  /** Environments of all issues with the requested status. */
  environments: string[];
}

// An issue belongs to the environment of its latest event (issue #129). Uses idx_events_issue_received.
const WITH_ENVIRONMENT_SQL = `WITH candidates AS (
  SELECT id, title, culprit, level, event_count, first_seen, last_seen, status, resolved_mode,
    (SELECT environment FROM events WHERE events.issue_id = issues.id
     ORDER BY received_at DESC LIMIT 1) AS environment
  FROM issues WHERE project_id = ?1 AND (?2 = 'all' OR status = ?2)
)`;

export async function listIssues(
  db: D1Database,
  projectId: string,
  filter: IssueFilter,
  now = new Date(),
): Promise<IssuePage> {
  // instr, not LIKE: D1 limits a LIKE pattern to 50 bytes. lower() only folds ASCII letters, so
  // the text is also compared as typed.
  const [page, environments] = await db.batch<IssueListRow>([
    db.prepare(
      `${WITH_ENVIRONMENT_SQL}
       SELECT *, COUNT(*) OVER () AS total FROM candidates
       WHERE (?3 = '' OR instr(title, ?3) > 0 OR instr(lower(title), lower(?3)) > 0
           OR instr(lower(COALESCE(culprit, '')), lower(?3)) > 0)
         AND (?4 = '' OR environment = ?4)
       ORDER BY ${SORT_SQL[filter.sort]}, id LIMIT ?5`,
    ).bind(projectId, filter.status, filter.search, filter.environment, filter.limit),
    db.prepare(
      `${WITH_ENVIRONMENT_SQL}
       SELECT DISTINCT environment FROM candidates WHERE environment <> '' ORDER BY environment`,
    ).bind(projectId, filter.status),
  ]);

  const rows = page.results ?? [];
  const trends = await loadTrends(db, rows.map((row) => row.id), now);
  const emptyTrend = fillTrend(new Map(), now);
  return {
    issues: rows.map((row) => ({
      id: row.id,
      title: row.title,
      culprit: row.culprit,
      level: row.level,
      eventCount: row.event_count,
      firstSeen: row.first_seen,
      lastSeen: row.last_seen,
      status: row.status,
      // A "regressed" indicator is inferred from the current state (data-model.md,
      // specs/005-releases research.md §9) — unresolved but with a resolution history.
      regressed: row.status === "unresolved" && row.resolved_mode !== null,
      environment: row.environment,
      trend: trends.get(row.id) ?? emptyTrend,
    })),
    total: rows[0]?.total ?? 0,
    environments: (environments.results ?? []).map((row) => row.environment as string),
  };
}

export interface IssueSummary {
  total: number;
  unresolved: number;
  /** Unresolved issues that came back after being resolved. */
  regressed: number;
  /** Unresolved issues first seen in the last 24 hours. */
  fresh: number;
  trend: TrendPoint[];
}

export async function summarizeIssues(
  db: D1Database,
  projectId: string,
  now = new Date(),
): Promise<IssueSummary> {
  const days = fillTrend(new Map(), now);
  const [counts, events] = await db.batch<Record<string, number | string | null>>([
    db.prepare(
      `SELECT COUNT(*) AS total,
         COUNT(*) FILTER (WHERE status = 'unresolved') AS unresolved,
         COUNT(*) FILTER (WHERE status = 'unresolved' AND resolved_mode IS NOT NULL) AS regressed,
         COUNT(*) FILTER (WHERE status = 'unresolved' AND first_seen > datetime(?2, '-1 day')) AS fresh
       FROM issues WHERE project_id = ?1`,
    ).bind(projectId, now.toISOString()),
    db.prepare(
      `SELECT date(received_at) AS day, COUNT(*) AS count FROM events
       WHERE project_id = ?1 AND received_at >= ?2 GROUP BY day`,
    ).bind(projectId, `${days[0].date} 00:00:00`),
  ]);
  const row = counts.results[0];
  return {
    total: Number(row.total),
    unresolved: Number(row.unresolved),
    regressed: Number(row.regressed),
    fresh: Number(row.fresh),
    trend: fillTrend(
      new Map(events.results.map((day) => [String(day.day), Number(day.count)])),
      now,
    ),
  };
}
