const WINDOW = "-24 hours";

export interface OperationSummary {
  name: string;
  op: string | null;
  p50Ms: number;
  p95Ms: number;
  count: number;
  latestTransactionId: string;
}

// Operations of the last 24 hours, slowest p95 first (specs/003-distributed-tracing research.md §7).
// The p-th percentile is the value at position floor(count * p) of the durations in ascending
// order, or the first one. One query for all operations: D1 limits the queries of a request.
export async function summarizeOperations(
  db: D1Database,
  projectId: string,
  limit: number | null = null,
): Promise<OperationSummary[]> {
  const { results } = await db
    .prepare(
      `WITH recent AS (
         SELECT id, name, op, duration_ms,
           COUNT(*) OVER (PARTITION BY name) AS total,
           ROW_NUMBER() OVER (PARTITION BY name ORDER BY duration_ms) AS position,
           ROW_NUMBER() OVER (PARTITION BY name ORDER BY started_at DESC) AS recency
         FROM transactions
         WHERE project_id = ?1 AND started_at > datetime('now', '${WINDOW}')
       )
       SELECT name, MAX(op) AS op, COUNT(*) AS count,
         MAX(CASE WHEN position = MAX(1, CAST(total * 0.50 AS INTEGER)) THEN duration_ms END) AS p50Ms,
         MAX(CASE WHEN position = MAX(1, CAST(total * 0.95 AS INTEGER)) THEN duration_ms END) AS p95Ms,
         MAX(CASE WHEN recency = 1 THEN id END) AS latestTransactionId
       FROM recent GROUP BY name ORDER BY p95Ms DESC, name LIMIT ?2`,
    )
    .bind(projectId, limit ?? -1)
    .all<OperationSummary>();
  return results;
}
