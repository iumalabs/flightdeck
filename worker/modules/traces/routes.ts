import { Hono } from "hono";
import { sessionAuth } from "../../auth/session.ts";
import type { SessionIdentity } from "../../auth/session.ts";
import { summarizeOperations, transactionReleases } from "../ingest/percentiles.ts";
import { mergeSpans } from "../ingest/streamed-spans.ts";
import { extractMatchingLines } from "../logs/extract.ts";
import { resolveRequestedProject } from "../projects/resolve.ts";

interface Env {
  DB: D1Database;
  LOGS: R2Bucket;
}

export const tracesRoutes = new Hono<
  { Bindings: Env; Variables: { identity: SessionIdentity } }
>();

tracesRoutes.use("*", sessionAuth);

// contracts/traces-internal-api.md's GET /api/internal/traces — grouped by operation name, with
// on-demand p50/p95 (research.md §7) over the trailing 24h window; an operation with zero
// transactions in that window is simply absent, not shown with zeroed figures. `release` replaces the
// window with everything stored of that release, so that two releases can be compared.
tracesRoutes.get("/", async (c) => {
  // scoped by project_id (specs/008-multi-project-support) since data-model.md's indexes are
  // keyed on (project_id, name, started_at).
  const project = await resolveRequestedProject(c.env.DB, c.req.query("project") ?? null);
  if (!project) return c.json({ operations: [], releases: [] });

  const requested = Number(c.req.query("limit"));
  const limit = Number.isInteger(requested) && requested > 0 ? requested : null;
  const [operations, releases] = await Promise.all([
    summarizeOperations(c.env.DB, project.id, {
      limit,
      release: c.req.query("release") || null,
    }),
    // The overview asks for a few operations again and again, and has no filter.
    limit ? [] : transactionReleases(c.env.DB, project.id),
  ]);
  return c.json({ operations, releases });
});

// contracts/traces-internal-api.md's addition — GET /api/internal/traces/by-trace-id/{traceId},
// the resolution step this contract's own text describes ("resolving it to a specific transaction
// detail page requires a lookup by trace_id... not a direct id match") but had left unspecified as
// a distinct route when originally written. Hono resolves the literal "by-trace-id" static segment
// ahead of the dynamic ":id" segment at the same position regardless of registration order (the
// same precedence ingest/routes.ts's "internal" project_id guard already relies on).
tracesRoutes.get("/by-trace-id/:traceId", async (c) => {
  const traceId = c.req.param("traceId");
  const project = await resolveRequestedProject(c.env.DB, c.req.query("project") ?? null);
  if (!project) return c.json({ transactionId: null });

  const row = await c.env.DB
    .prepare(`SELECT id FROM transactions WHERE trace_id = ?1 AND project_id = ?2 LIMIT 1`)
    .bind(traceId, project.id)
    .first<{ id: string }>();
  return c.json({ transactionId: row?.id ?? null });
});

// 50 batches of up to 100 KB are far more than a waterfall can show.
const MAX_SPAN_BATCHES = 50;

interface TransactionRow {
  id: string;
  project_id: string;
  trace_id: string;
  sdk_event_id: string;
  name: string;
  op: string | null;
  duration_ms: number;
  start_timestamp: number;
  started_at: string;
  spans_json: string;
  release: string | null;
  release_id: string | null;
  environment: string | null;
}

interface LinkedErrorRow {
  issue_id: string;
  title: string;
  level: string;
}

// contracts/traces-internal-api.md's GET /api/internal/traces/{id} — {id} is transactions.id, not
// the raw trace_id (mirrors Module 2's issues.id-keyed detail route). linkedErrors is [] rather
// than omitted when no error shares this transaction's trace_id (spec FR-009's "absent, not an
// error state").
tracesRoutes.get("/:id", async (c) => {
  const id = c.req.param("id");
  const project = await resolveRequestedProject(c.env.DB, c.req.query("project") ?? null);
  if (!project) return c.text("Not Found", 404);

  const transaction = await c.env.DB
    .prepare(
      `SELECT id, project_id, trace_id, sdk_event_id, name, op, duration_ms, start_timestamp, started_at, spans_json,
              release, environment,
              (SELECT r.id FROM releases r
               WHERE r.project_id = t.project_id AND r.version = t.release) AS release_id
       FROM transactions t WHERE id = ?1 AND project_id = ?2`,
    )
    .bind(id, project.id)
    .first<TransactionRow>();

  if (!transaction) {
    return c.text("Not Found", 404);
  }

  // Streamed spans that arrived apart from this transaction (issue #225).
  const { results: batches } = await c.env.DB
    .prepare(
      `SELECT spans_json FROM span_batches
       WHERE project_id = ?1 AND segment_id = ?2 AND trace_id = ?3
       ORDER BY received_at LIMIT ${MAX_SPAN_BATCHES}`,
    )
    .bind(transaction.project_id, transaction.sdk_event_id, transaction.trace_id)
    .all<{ spans_json: string }>();
  const spans = mergeSpans([
    transaction.spans_json,
    ...(batches ?? []).map((batch) => batch.spans_json),
  ]);

  const { results: linkedErrors } = await c.env.DB
    .prepare(
      `SELECT DISTINCT issues.id AS issue_id, issues.title, issues.level
       FROM events JOIN issues ON events.issue_id = issues.id
       WHERE events.project_id = ?1 AND events.trace_id = ?2`,
    )
    .bind(transaction.project_id, transaction.trace_id)
    .all<LinkedErrorRow>();

  // contracts/logs-internal-api.md's addition (specs/004-structured-logs) — resolved via
  // log_batch_traces then the same read-time R2 extraction search uses (research.md §6 there).
  const { results: logBatches } = await c.env.DB
    .prepare(
      `SELECT lb.r2_object_key FROM log_batch_traces lbt
       JOIN log_batches lb ON lb.id = lbt.batch_id
       WHERE lbt.trace_id = ?1`,
    )
    .bind(transaction.trace_id)
    .all<{ r2_object_key: string }>();
  const logs = (
    await Promise.all(
      (logBatches ?? []).map((batch) =>
        extractMatchingLines(c.env.LOGS, batch.r2_object_key, { traceId: transaction.trace_id })
      ),
    )
  ).flat();

  return c.json({
    id: transaction.id,
    traceId: transaction.trace_id,
    name: transaction.name,
    op: transaction.op,
    durationMs: transaction.duration_ms,
    startedAt: transaction.started_at,
    startTimestamp: transaction.start_timestamp,
    // Without an id, the release has no page: a transaction does not create one.
    release: transaction.release && {
      version: transaction.release,
      id: transaction.release_id,
    },
    environment: transaction.environment,
    spans: spans.map((span) => ({
      spanId: span.span_id,
      parentSpanId: span.parent_span_id ?? null,
      op: span.op ?? null,
      description: span.description ?? null,
      startTimestamp: span.start_timestamp,
      timestamp: span.timestamp,
      status: span.status ?? null,
    })),
    linkedErrors: (linkedErrors ?? []).map((row) => ({
      issueId: row.issue_id,
      title: row.title,
      level: row.level,
    })),
    logs: logs.map((line) => ({
      timestamp: line.timestamp,
      level: line.level,
      body: line.body,
    })),
  });
});
