// Queue consumer for trace ingest — research.md §4-6 (specs/003-distributed-tracing). Each
// message is processed independently (own try/catch, own ack/retry) so one malformed transaction
// in a batch never blocks or rolls back the other messages in it — deliberately NOT one
// `db.batch()` call for the whole batch, since D1's batch runs its statements as a single
// transaction and would roll every message back together on one failure, contradicting research.md
// §4's explicit per-message independence requirement.

const MAX_LABEL_LENGTH = 250; // as in Sentry's protocol

export interface QueuedTransaction {
  projectId: string;
  traceId: string;
  sdkEventId: string;
  name: string;
  op: string | null;
  startTimestamp: number;
  timestamp: number;
  spans: unknown[];
  // Absent in messages queued by a version before 0.19.
  release?: string | null;
  environment?: string | null;
}

/** A release or environment name as the SDK sent it, or null when it is missing or unusable. */
export function versionLabel(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 && value.length <= MAX_LABEL_LENGTH
    ? value
    : null;
}

// Spans that arrived without the root span of their segment (issue #225). `id` is assigned before
// the message is queued, so a redelivery inserts nothing.
export interface QueuedSpanBatch {
  kind: "spans";
  id: string;
  projectId: string;
  traceId: string;
  segmentId: string;
  spans: unknown[];
}

interface Env {
  DB: D1Database;
}

// timestamp/start_timestamp are epoch seconds with fractional precision, per Sentry's protocol
// (research.md §2) — computed once here, never recomputed at read time (data-model.md).
export function computeDurationMs(startTimestamp: number, timestamp: number): number {
  return Math.max(0, Math.round((timestamp - startTimestamp) * 1000));
}

export async function handleTraceIngestBatch(
  batch: MessageBatch<QueuedTransaction | QueuedSpanBatch>,
  env: Env,
): Promise<void> {
  for (const message of batch.messages) {
    try {
      const t = message.body;
      if ("kind" in t) {
        await env.DB
          .prepare(
            `INSERT INTO span_batches (id, project_id, trace_id, segment_id, spans_json)
             VALUES (?1, ?2, ?3, ?4, ?5) ON CONFLICT(id) DO NOTHING`,
          )
          .bind(t.id, t.projectId, t.traceId, t.segmentId, JSON.stringify(t.spans))
          .run();
        message.ack();
        continue;
      }

      const durationMs = computeDurationMs(t.startTimestamp, t.timestamp);

      // ON CONFLICT DO NOTHING: a duplicate sdk_event_id — a client retry or a queue-level
      // redelivery under Cloudflare Queues' at-least-once semantics — is a no-op, mirroring
      // Module 2's event dedup (data-model.md's Validation rules).
      await env.DB
        .prepare(
          `INSERT INTO transactions
             (id, project_id, trace_id, sdk_event_id, name, op, duration_ms,
              start_timestamp, started_at, spans_json, received_at, release, environment)
           VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, datetime(?8, 'unixepoch'), ?9, datetime('now'), ?10, ?11)
           ON CONFLICT(project_id, sdk_event_id) DO NOTHING`,
        )
        .bind(
          crypto.randomUUID(),
          t.projectId,
          t.traceId,
          t.sdkEventId,
          t.name,
          t.op,
          durationMs,
          t.startTimestamp,
          JSON.stringify(t.spans ?? []),
          t.release ?? null,
          t.environment ?? null,
        )
        .run();

      message.ack();
    } catch (err) {
      console.error("trace-consumer: failed to write transaction, will retry", err);
      message.retry();
    }
  }
}
