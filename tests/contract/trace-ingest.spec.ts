import { expect, test } from "@playwright/test";
import { getDsnKey } from "./support/dsn-key.ts";
import { layoutWaterfall } from "../../worker/modules/ingest/waterfall-layout.ts";

// Contract tests against a real vite preview (research.md's testing rationale,
// specs/003-distributed-tracing) — hand-crafted "transaction" envelope items matching
// contracts/trace-ingest-api.md's grammar. Unlike Module 2's synchronous error-ingest tests, a
// `200` here only confirms enqueue, not queryability (research.md §9) — this suite polls
// GET /api/internal/v1/traces/by-trace-id/{traceId} with bounded retries rather than asserting
// immediately. T010's live spike confirmed local Queues emulation reliably delivers
// producer->consumer end to end (research.md §4), so polling against real local delivery is the
// primary design here, not a fallback.

// migration 0009: the demo project seeded by that migration is deterministically id 1.
const DEMO_PROJECT_ID = "1";

function buildTransactionEnvelope(
  eventId: string,
  traceId: string,
  rootSpanId: string,
  name: string,
  spans: Record<string, unknown>[] = [],
): string {
  const startTimestamp = Date.now() / 1000 - 5;
  const payload = {
    event_id: eventId,
    type: "transaction",
    start_timestamp: startTimestamp,
    timestamp: startTimestamp + 0.5,
    transaction_info: { source: "route", transaction: name },
    contexts: {
      trace: { trace_id: traceId, span_id: rootSpanId, parent_span_id: null, op: "http.server" },
    },
    spans,
  };
  const payloadJson = JSON.stringify(payload);
  const payloadBytes = new TextEncoder().encode(payloadJson).length;
  const envelopeHeader = JSON.stringify({ event_id: eventId });
  const itemHeader = JSON.stringify({ type: "transaction", length: payloadBytes });
  return [envelopeHeader, itemHeader, payloadJson].join("\n");
}

// Bounded retries with a short backoff (research.md §9) — NOT an unbounded wait. The budget must
// comfortably exceed the queue consumer's own `maxBatchTimeout` (5s, cloudflare.config.ts) since a
// message may sit unflushed until that timeout fires if it doesn't first hit max_batch_size.
async function pollForTransaction(
  request: import("@playwright/test").APIRequestContext,
  traceId: string,
  attempts = 12,
): Promise<string | null> {
  for (let i = 0; i < attempts; i++) {
    const res = await request.get(`/api/internal/v1/traces/by-trace-id/${traceId}`, {
      headers: { Cookie: await sessionCookieHeader() },
    });
    if (res.ok()) {
      const body = await res.json() as { transactionId: string | null };
      if (body.transactionId) return body.transactionId;
    }
    await new Promise((resolve) => setTimeout(resolve, 750));
  }
  return null;
}

// Playwright's own storageState/session fixture isn't wired for this contract-test project — reuse
// the same hand-rolled test-session minting Module 1's e2e tests already established.
import { executeSql } from "../support/d1.ts";
import { mintTestSession } from "../e2e/support/session.ts";

let cachedCookie: string | null = null;
async function sessionCookieHeader(): Promise<string> {
  if (!cachedCookie) {
    const token = await mintTestSession({
      sub: "contract-traces",
      email: "contract-traces@example.com",
      role: "member",
    });
    cachedCookie = `fd_session=${token}`;
  }
  return cachedCookie;
}

test("a transaction envelope item is enqueued and becomes queryable", async ({ request }) => {
  const dsnKey = await getDsnKey();
  const eventId = crypto.randomUUID();
  const traceId = crypto.randomUUID().replace(/-/g, "");
  const rootSpanId = crypto.randomUUID().replace(/-/g, "").slice(0, 16);
  const body = buildTransactionEnvelope(eventId, traceId, rootSpanId, "GET /contract-test");

  const ingest = await request.post(
    `/api/${DEMO_PROJECT_ID}/envelope?sentry_key=${dsnKey}&sentry_version=7`,
    { data: body },
  );
  expect(ingest.status()).toBe(200); // enqueue acknowledgment, not a durability guarantee

  const transactionId = await pollForTransaction(request, traceId);
  expect(transactionId).not.toBeNull();
});

test("an unknown DSN key is rejected, fail closed, no transaction recorded", async ({ request }) => {
  const eventId = crypto.randomUUID();
  const traceId = crypto.randomUUID().replace(/-/g, "");
  const rootSpanId = crypto.randomUUID().replace(/-/g, "").slice(0, 16);
  const body = buildTransactionEnvelope(eventId, traceId, rootSpanId, "GET /rejected");

  const response = await request.post(
    `/api/${DEMO_PROJECT_ID}/envelope?sentry_key=not-a-real-key&sentry_version=7`,
    { data: body },
  );
  expect(response.status()).toBe(403);

  const transactionId = await pollForTransaction(request, traceId, 2);
  expect(transactionId).toBeNull();
});

// T040 (Phase 7 Convergence, specs/003-distributed-tracing/tasks.md) — a transaction item whose
// serialized queue message exceeds Cloudflare Queues' 128,000-byte single-message limit (but stays
// comfortably under the envelope-level MAX_ENVELOPE_BYTES of 1 MB) must be rejected cleanly with
// 413, not thrown uncaught out of `.send()` into Hono's generic 500 app.onError handler.
test("an oversized transaction item is rejected with 413, not a generic 500", async ({ request }) => {
  const dsnKey = await getDsnKey();
  const eventId = crypto.randomUUID();
  const traceId = crypto.randomUUID().replace(/-/g, "");
  const rootSpanId = crypto.randomUUID().replace(/-/g, "").slice(0, 16);
  // A single padded span comfortably pushes the serialized QueuedTransaction over 127,000 bytes
  // while the whole envelope body stays well under the 1 MB MAX_ENVELOPE_BYTES ceiling.
  const oversizedSpans = [{
    span_id: crypto.randomUUID().replace(/-/g, "").slice(0, 16),
    op: "db.query",
    description: "x".repeat(150_000),
  }];
  const body = buildTransactionEnvelope(
    eventId,
    traceId,
    rootSpanId,
    "GET /oversized-item",
    oversizedSpans,
  );

  const ingest = await request.post(
    `/api/${DEMO_PROJECT_ID}/envelope?sentry_key=${dsnKey}&sentry_version=7`,
    { data: body },
  );
  expect(ingest.status()).toBe(413);

  const transactionId = await pollForTransaction(request, traceId, 2);
  expect(transactionId).toBeNull();
});

// Regression guard for GitHub issue #79 (waterfall renders no bars — layoutWaterfall() expected
// snake_case fields while the real internal API returns camelCase per
// contracts/traces-internal-api.md). Unlike waterfall-layout.test.ts's unit tests, this feeds
// layoutWaterfall() the ACTUAL response from a real ingested transaction — a hand-typed fixture in
// the function's own expected shape can't catch a mismatch between that shape and what the API
// genuinely emits, which is exactly how this bug slipped past the previous test suite.
test("the real internal API response lays out into non-NaN waterfall positions", async ({ request }) => {
  const dsnKey = await getDsnKey();
  const eventId = crypto.randomUUID();
  const traceId = crypto.randomUUID().replace(/-/g, "");
  const rootSpanId = crypto.randomUUID().replace(/-/g, "").slice(0, 16);
  const childSpanId = crypto.randomUUID().replace(/-/g, "").slice(0, 16);
  const body = buildTransactionEnvelope(eventId, traceId, rootSpanId, "GET /waterfall-regression", [
    {
      span_id: childSpanId,
      parent_span_id: rootSpanId,
      op: "db.query",
      description: "SELECT 1",
      start_timestamp: Date.now() / 1000 - 4.9,
      timestamp: Date.now() / 1000 - 4.7,
      status: "ok",
    },
  ]);

  const ingest = await request.post(
    `/api/${DEMO_PROJECT_ID}/envelope?sentry_key=${dsnKey}&sentry_version=7`,
    { data: body },
  );
  expect(ingest.status()).toBe(200);

  const transactionId = await pollForTransaction(request, traceId);
  expect(transactionId).not.toBeNull();

  const detail = await request.get(`/api/internal/v1/traces/${transactionId}`, {
    headers: { Cookie: await sessionCookieHeader() },
  });
  expect(detail.ok()).toBe(true);
  const transaction = await detail.json() as {
    startTimestamp: number;
    durationMs: number;
    spans: {
      spanId: string;
      parentSpanId: string | null;
      startTimestamp: number;
      timestamp: number;
    }[];
  };
  expect(transaction.spans.length).toBe(1);

  const transactionEnd = transaction.startTimestamp + transaction.durationMs / 1000;
  const laidOut = layoutWaterfall(transaction.startTimestamp, transactionEnd, transaction.spans);

  expect(laidOut.length).toBe(1);
  expect(Number.isNaN(laidOut[0].leftPercent)).toBe(false);
  expect(Number.isNaN(laidOut[0].widthPercent)).toBe(false);
  expect(laidOut[0].widthPercent).toBeGreaterThan(0);
  expect(laidOut[0].depth).toBe(1);
});

test("submitting the same transaction twice does not duplicate it", async ({ request }) => {
  const dsnKey = await getDsnKey();
  const eventId = crypto.randomUUID();
  const traceId = crypto.randomUUID().replace(/-/g, "");
  const rootSpanId = crypto.randomUUID().replace(/-/g, "").slice(0, 16);
  const url = `/api/${DEMO_PROJECT_ID}/envelope?sentry_key=${dsnKey}&sentry_version=7`;
  const body = buildTransactionEnvelope(eventId, traceId, rootSpanId, "GET /dedup-test");

  const first = await request.post(url, { data: body });
  expect(first.status()).toBe(200);
  const transactionId = await pollForTransaction(request, traceId);
  expect(transactionId).not.toBeNull();

  const second = await request.post(url, { data: body });
  expect(second.status()).toBe(200); // still accepted, just a no-op on the duplicate sdk_event_id

  await new Promise((resolve) => setTimeout(resolve, 1000)); // let a redundant enqueue drain, if any
  const detail = await request.get(`/api/internal/v1/traces/${transactionId}`, {
    headers: { Cookie: await sessionCookieHeader() },
  });
  expect(detail.ok()).toBe(true);
});

// The envelope of an SDK with span streaming, the default since version 11 (issue #225).
function buildSpanEnvelope(spans: Record<string, unknown>[]): string {
  const itemHeader = {
    type: "span",
    item_count: spans.length,
    content_type: "application/vnd.sentry.items.span.v2+json",
  };
  return ["{}", JSON.stringify(itemHeader), JSON.stringify({ version: 2, items: spans })]
    .join("\n");
}

test("streamed spans from several envelopes become one trace, whatever order they arrive in", async ({ request }) => {
  const dsnKey = await getDsnKey();
  const traceId = crypto.randomUUID().replace(/-/g, "");
  const spanId = () => crypto.randomUUID().replace(/-/g, "").slice(0, 16);
  const [rootId, parentId, childId, siblingId] = [spanId(), spanId(), spanId(), spanId()];
  const start = Date.now() / 1000 - 5;
  const span = (id: string, parent: string | undefined, op: string, from: number, to: number) => ({
    trace_id: traceId,
    span_id: id,
    parent_span_id: parent,
    name: `${op} ${id}`,
    start_timestamp: start + from,
    end_timestamp: start + to,
    status: "ok",
    is_segment: id === rootId,
    attributes: {
      "sentry.op": { value: op, type: "string" },
      "sentry.segment.id": { value: rootId, type: "string" },
    },
  });

  const envelopes = [
    [span(childId, parentId, "db.query", 0.2, 0.3)],
    [span(parentId, rootId, "function", 0.1, 0.4), span(rootId, undefined, "http.server", 0, 1)],
    [span(siblingId, rootId, "http.client", 0.5, 0.6)],
  ];
  for (const spans of envelopes) {
    const res = await request.post(`/api/${DEMO_PROJECT_ID}/envelope/?sentry_key=${dsnKey}`, {
      data: buildSpanEnvelope(spans),
    });
    expect(res.status()).toBe(200);
  }

  const transactionId = await pollForTransaction(request, traceId);
  expect(transactionId).not.toBeNull();
  await expect(async () => {
    const res = await request.get(`/api/internal/v1/traces/${transactionId}`, {
      headers: { Cookie: await sessionCookieHeader() },
    });
    const trace = await res.json();
    expect(trace).toMatchObject({ op: "http.server", durationMs: 1000 });
    expect(trace.spans.map((s: { spanId: string }) => s.spanId))
      .toEqual([parentId, childId, siblingId]);
  }).toPass({ timeout: 15_000 });
});

test("a transaction keeps its release and environment, from both formats", async ({ request }) => {
  const dsnKey = await getDsnKey();
  const hex = (length: number) => crypto.randomUUID().replace(/-/g, "").slice(0, length);
  const [knownRelease, newRelease] = [`tx-known-${hex(8)}`, `tx-new-${hex(8)}`];
  const send = async (data: string) => {
    const res = await request.post(`/api/${DEMO_PROJECT_ID}/envelope/?sentry_key=${dsnKey}`, {
      data,
    });
    expect(res.status()).toBe(200);
  };

  // A session creates its release.
  const session = {
    sid: crypto.randomUUID(),
    init: true,
    status: "ok",
    errors: 0,
    started: new Date().toISOString(),
    attrs: { release: knownRelease },
  };
  await send(`{}\n{"type":"session"}\n${JSON.stringify(session)}`);
  const [transactionTrace, spanTrace] = [hex(32), hex(32)];
  const start = Date.now() / 1000 - 5;
  const item = {
    event_id: hex(32),
    type: "transaction",
    transaction: `GET /${knownRelease}`,
    start_timestamp: start,
    timestamp: start + 0.2,
    release: knownRelease,
    environment: "staging",
    contexts: { trace: { trace_id: transactionTrace, span_id: hex(16) } },
  };
  await send(`{}\n{"type":"transaction"}\n${JSON.stringify(item)}`);
  await send(buildSpanEnvelope([{
    trace_id: spanTrace,
    span_id: hex(16),
    name: `GET /${newRelease}`,
    start_timestamp: start,
    end_timestamp: start + 0.4,
    status: "ok",
    is_segment: true,
    attributes: {
      "sentry.release": { value: newRelease, type: "string" },
      "sentry.environment": { value: "production", type: "string" },
    },
  }]));

  const headers = { Cookie: await sessionCookieHeader() };
  const detail = async (traceId: string) => {
    const id = await pollForTransaction(request, traceId);
    return await (await request.get(`/api/internal/v1/traces/${id}`, { headers })).json();
  };
  expect(await detail(transactionTrace)).toMatchObject({
    release: { version: knownRelease, id: expect.any(String) },
    environment: "staging",
  });
  expect(await detail(spanTrace)).toMatchObject({
    release: { version: newRelease, id: null },
    environment: "production",
  });
  expect(await executeSql(`SELECT id FROM releases WHERE version = '${newRelease}'`)).toEqual([]);

  const list = await (await request.get(`/api/internal/v1/traces?release=${newRelease}`, {
    headers,
  })).json();
  expect(list.operations.map((o: { name: string }) => o.name)).toEqual([`GET /${newRelease}`]);
  expect(list.releases).toEqual(expect.arrayContaining([knownRelease, newRelease]));
});
