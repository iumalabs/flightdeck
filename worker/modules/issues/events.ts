import type { Breadcrumb, EventPayload, StackFrame, UserContext } from "../ingest/types.ts";

export const EVENTS_PAGE_SIZE = 25;

export interface EventDetails {
  stacktrace: { frames?: StackFrame[] } | null;
  breadcrumbs: Breadcrumb[];
  tags: Record<string, string>;
  contexts: Record<string, unknown>;
  // issue #130 — Sentry's standard `Sentry.setUser({...})` shape, carried through from the raw
  // event payload the same way tags/contexts already are.
  user: UserContext | null;
}

export function shapeEvent(payload: EventPayload): EventDetails {
  const exceptionValue = payload.exception?.values?.at(-1);
  const breadcrumbs = Array.isArray(payload.breadcrumbs)
    ? payload.breadcrumbs
    : payload.breadcrumbs?.values ?? [];

  return {
    stacktrace: exceptionValue?.stacktrace ?? null,
    breadcrumbs,
    tags: payload.tags ?? {},
    contexts: payload.contexts ?? {},
    user: payload.user ?? null,
  };
}

interface EventRow {
  id: string;
  payload: string;
  trace_id: string | null;
  environment: string | null;
  release: string | null;
  received_at: string;
  newer_id: string | null;
  older_id: string | null;
}

export interface StoredEvent {
  id: string;
  receivedAt: string;
  environment: string | null;
  release: string | null;
  traceId: string | null;
  /** Neighbours among the stored events of the same issue; null at either end. */
  newerId: string | null;
  olderId: string | null;
  /** Null when the stored payload cannot be read. */
  payload: EventPayload | null;
}

// received_at has whole seconds, so rowid (the order of insertion) decides between equal times.
const EVENT_SQL = `SELECT id, payload, trace_id, environment, release, received_at,
    (SELECT n.id FROM events n WHERE n.issue_id = e.issue_id
       AND (n.received_at, n.rowid) > (e.received_at, e.rowid)
     ORDER BY n.received_at, n.rowid LIMIT 1) AS newer_id,
    (SELECT o.id FROM events o WHERE o.issue_id = e.issue_id
       AND (o.received_at, o.rowid) < (e.received_at, e.rowid)
     ORDER BY o.received_at DESC, o.rowid DESC LIMIT 1) AS older_id
  FROM events e WHERE e.issue_id = ?1`;

/** One stored event of an issue, or its latest when no id is given. */
export async function loadEvent(
  db: D1Database,
  issueId: string,
  eventId?: string,
): Promise<StoredEvent | null> {
  const statement = eventId === undefined
    ? db.prepare(`${EVENT_SQL} ORDER BY e.received_at DESC, e.rowid DESC LIMIT 1`).bind(issueId)
    : db.prepare(`${EVENT_SQL} AND e.id = ?2`).bind(issueId, eventId);
  const row = await statement.first<EventRow>();
  if (!row) return null;

  let payload: EventPayload | null = null;
  try {
    payload = JSON.parse(row.payload) as EventPayload;
  } catch {
    // Shown as an event without details.
  }
  return {
    id: row.id,
    receivedAt: row.received_at,
    environment: row.environment,
    release: row.release,
    traceId: row.trace_id,
    newerId: row.newer_id,
    olderId: row.older_id,
    payload,
  };
}

export interface EventListItem {
  id: string;
  receivedAt: string;
  environment: string | null;
  release: string | null;
  message: string | null;
  user: string | null;
}

export interface EventPage {
  events: EventListItem[];
  /** Id to pass as `before` for the next page; null on the last one. */
  next: string | null;
}

// Newest first. Payloads can be large, so SQLite picks out the two values a list shows.
export async function listEvents(
  db: D1Database,
  issueId: string,
  before: string | null,
): Promise<EventPage> {
  const { results } = await db
    .prepare(
      `SELECT id, received_at, environment, release,
         substr(COALESCE(
           json_extract(payload, '$.exception.values[#-1].value'),
           json_extract(payload, '$.logentry.formatted'),
           json_extract(payload, '$.logentry.message'),
           json_extract(payload, '$.message.formatted'),
           json_extract(payload, '$.message.message'),
           json_extract(payload, '$.message')), 1, 300) AS message,
         CAST(COALESCE(
           json_extract(payload, '$.user.email'),
           json_extract(payload, '$.user.username'),
           json_extract(payload, '$.user.id'),
           json_extract(payload, '$.user.ip_address')) AS TEXT) AS user
       FROM events WHERE issue_id = ?1 AND (?2 IS NULL OR (received_at, rowid) <
         (SELECT received_at, rowid FROM events WHERE id = ?2 AND issue_id = ?1))
       ORDER BY received_at DESC, rowid DESC LIMIT ?3`,
    )
    .bind(issueId, before, EVENTS_PAGE_SIZE + 1)
    .all<{
      id: string;
      received_at: string;
      environment: string | null;
      release: string | null;
      message: string | null;
      user: string | null;
    }>();
  const page = results.slice(0, EVENTS_PAGE_SIZE);
  return {
    events: page.map(({ received_at, ...row }) => ({ ...row, receivedAt: received_at })),
    next: results.length > EVENTS_PAGE_SIZE ? page[page.length - 1].id : null,
  };
}
