import { scrub } from "./scrub.ts";
import { type QueuedSpanBatch, type QueuedTransaction, versionLabel } from "./trace-consumer.ts";

// Streamed spans (issue #225), the default of Sentry SDK 11. An envelope holds a batch of finished
// spans instead of a whole transaction. The root span of a segment, `is_segment`, is what used to be
// the transaction; its children name it in the attribute "sentry.segment.id" and can arrive in
// earlier or later envelopes.
//
// Only the fields the waterfall shows are kept. The attributes of every span repeat the user's id,
// email and IP address, which nothing here needs.

/** The shape of one entry in `spans_json`: a span as Sentry's transaction protocol describes it. */
export interface StoredSpan {
  span_id: string;
  parent_span_id?: string | null;
  op?: string | null;
  description?: string | null;
  start_timestamp: number;
  timestamp: number;
  status?: string | null;
}

export interface StreamedSpans {
  messages: (QueuedTransaction | QueuedSpanBatch)[];
  dropped: number; // incomplete spans, and those above the limits
}

const MAX_SPANS = 1_000; // the SDK's own limit for one envelope
const MAX_SEGMENTS = 50;
const MAX_TEXT_LENGTH = 1_000;
const MAX_ID_LENGTH = 64;
// Leaves room for the other fields of a queue message, which can hold 128,000 bytes.
const MAX_SPANS_BYTES = 100_000;

// Web vitals of a page whose pageload span was not recorded. They are measurements, not operations.
const MEASUREMENT_OP = /^ui\.(webvital|interaction)\./;

interface Segment {
  traceId: string;
  id: string;
  root: StoredSpan | null;
  release: string | null;
  environment: string | null;
  spans: StoredSpan[];
}

function isId(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= MAX_ID_LENGTH;
}

function text(value: unknown): string | null {
  return typeof value === "string" ? scrub(value.slice(0, MAX_TEXT_LENGTH)) : null;
}

function attribute(span: Record<string, unknown>, name: string): unknown {
  const attributes = span.attributes as Record<string, { value?: unknown } | null> | null;
  return attributes?.[name]?.value;
}

function toStoredSpan(raw: Record<string, unknown>): StoredSpan | null {
  const { span_id, parent_span_id, start_timestamp, end_timestamp } = raw;
  if (!isId(span_id)) return null;
  if (!Number.isFinite(start_timestamp) || !Number.isFinite(end_timestamp)) return null;
  return {
    span_id,
    parent_span_id: isId(parent_span_id) ? parent_span_id : null,
    op: text(attribute(raw, "sentry.op")),
    description: text(raw.name),
    start_timestamp: start_timestamp as number,
    timestamp: end_timestamp as number,
    status: raw.status === "error" ? "error" : "ok",
  };
}

function chunkBySize(spans: StoredSpan[]): StoredSpan[][] {
  const encoder = new TextEncoder();
  const chunks: StoredSpan[][] = [[]];
  let size = 0;
  for (const span of spans) {
    const bytes = encoder.encode(JSON.stringify(span)).length + 1;
    if (size + bytes > MAX_SPANS_BYTES) {
      chunks.push([]);
      size = 0;
    }
    chunks[chunks.length - 1].push(span);
    size += bytes;
  }
  return chunks;
}

export function splitStreamedSpans(
  projectId: string,
  payload: Record<string, unknown> | null,
): StreamedSpans {
  const items = Array.isArray(payload?.items) ? payload.items : [];
  const segments = new Map<string, Segment>();
  let dropped = Math.max(0, items.length - MAX_SPANS);

  for (const raw of items.slice(0, MAX_SPANS)) {
    const span = raw && typeof raw === "object" ? toStoredSpan(raw) : null;
    const segmentId = raw?.is_segment === true
      ? span?.span_id
      : span && attribute(raw, "sentry.segment.id");
    if (!span || !isId(raw.trace_id) || !isId(segmentId)) {
      dropped += 1;
      continue;
    }

    const key = `${raw.trace_id} ${segmentId}`;
    let segment = segments.get(key);
    if (!segment) {
      if (segments.size >= MAX_SEGMENTS) {
        dropped += 1;
        continue;
      }
      segment = {
        traceId: raw.trace_id,
        id: segmentId,
        root: null,
        release: null,
        environment: null,
        spans: [],
      };
      segments.set(key, segment);
    }
    if (raw.is_segment === true) {
      segment.root = span;
      segment.release = versionLabel(attribute(raw, "sentry.release"));
      segment.environment = versionLabel(attribute(raw, "sentry.environment"));
    } else segment.spans.push(span);
  }

  const messages = [...segments.values()].flatMap((segment) => toMessages(projectId, segment));
  return { messages, dropped };
}

function toMessages(
  projectId: string,
  { traceId, id, root, release, environment, spans }: Segment,
): (QueuedTransaction | QueuedSpanBatch)[] {
  if (root && MEASUREMENT_OP.test(root.op ?? "")) return [];

  const messages: (QueuedTransaction | QueuedSpanBatch)[] = [];
  const chunks = chunkBySize(spans);
  if (root) {
    messages.push({
      projectId,
      traceId,
      sdkEventId: id,
      name: root.description || "unknown",
      op: root.op ?? null,
      startTimestamp: root.start_timestamp,
      timestamp: root.timestamp,
      spans: chunks.shift() ?? [],
      release,
      environment,
    });
  }
  for (const chunk of chunks) {
    if (chunk.length === 0) continue;
    messages.push({
      kind: "spans",
      id: crypto.randomUUID(),
      projectId,
      traceId,
      segmentId: id,
      spans: chunk,
    });
  }
  return messages;
}

function parseSpans(json: string): StoredSpan[] {
  try {
    const spans = JSON.parse(json);
    return Array.isArray(spans) ? spans : [];
  } catch {
    return []; // malformed spans never fail the whole trace view (specs/003, Edge Cases)
  }
}

/**
 * The spans of one transaction from all the rows that hold them, each span once, every parent
 * directly followed by its children in the order they started. Streamed spans arrive in the order
 * they ended, and an SDK can send the same batch again.
 */
export function mergeSpans(spansJson: string[]): StoredSpan[] {
  const byId = new Map<string, StoredSpan>();
  for (const span of spansJson.flatMap(parseSpans)) {
    if (span && !byId.has(span.span_id)) byId.set(span.span_id, span);
  }

  const children = new Map<string | null, StoredSpan[]>();
  for (const span of byId.values()) {
    const parent = span.parent_span_id && byId.has(span.parent_span_id)
      ? span.parent_span_id
      : null;
    const siblings = children.get(parent);
    if (siblings) siblings.push(span);
    else children.set(parent, [span]);
  }
  // Latest first: the stack below takes from the end.
  for (const siblings of children.values()) {
    siblings.reverse().sort((a, b) => b.start_timestamp - a.start_timestamp);
  }

  const ordered = new Set<StoredSpan>();
  const stack = [...children.get(null) ?? []];
  for (let span = stack.pop(); span; span = stack.pop()) {
    if (ordered.has(span)) continue;
    ordered.add(span);
    stack.push(...children.get(span.span_id) ?? []);
  }
  // Spans that are only reachable through a cycle of parents are listed last.
  return [...ordered, ...[...byId.values()].filter((span) => !ordered.has(span))];
}
