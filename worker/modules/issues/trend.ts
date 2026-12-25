// Events per day for an issue, as drawn by the issues list, issue detail and Overview.

export const TREND_DAYS = 14;

export interface TrendPoint {
  date: string; // YYYY-MM-DD, UTC
  count: number;
}

// D1 returns only days that have events; the chart needs every day, oldest first.
export function fillTrend(counts: Map<string, number>, now: Date, days = TREND_DAYS): TrendPoint[] {
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  return Array.from({ length: days }, (_, i) => {
    const date = new Date(today - (days - 1 - i) * 86_400_000).toISOString().slice(0, 10);
    return { date, count: counts.get(date) ?? 0 };
  });
}

function trendStart(now: Date): string {
  return `${fillTrend(new Map(), now)[0].date} 00:00:00`;
}

export async function loadTrends(
  db: D1Database,
  issueIds: string[],
  now = new Date(),
): Promise<Map<string, TrendPoint[]>> {
  const { results } = await db
    .prepare(
      `SELECT issue_id, date(received_at) AS day, COUNT(*) AS count FROM events
       WHERE issue_id IN (SELECT value FROM json_each(?1)) AND received_at >= ?2
       GROUP BY issue_id, day`,
    )
    .bind(JSON.stringify(issueIds), trendStart(now))
    .all<{ issue_id: string; day: string; count: number }>();

  const byIssue = new Map<string, Map<string, number>>();
  for (const row of results ?? []) {
    const counts = byIssue.get(row.issue_id) ?? new Map<string, number>();
    counts.set(row.day, row.count);
    byIssue.set(row.issue_id, counts);
  }
  return new Map([...byIssue].map(([id, counts]) => [id, fillTrend(counts, now)]));
}

export async function loadIssueTrend(
  db: D1Database,
  issueId: string,
  now = new Date(),
): Promise<TrendPoint[]> {
  const { results } = await db
    .prepare(
      `SELECT date(received_at) AS day, COUNT(*) AS count FROM events
       WHERE issue_id = ?1 AND received_at >= ?2 GROUP BY day`,
    )
    .bind(issueId, trendStart(now))
    .all<{ day: string; count: number }>();
  return fillTrend(new Map((results ?? []).map((row) => [row.day, row.count])), now);
}
