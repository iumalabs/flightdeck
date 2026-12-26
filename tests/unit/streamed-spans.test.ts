import { assert, assertEquals } from "@std/assert";
import { mergeSpans, splitStreamedSpans } from "../../worker/modules/ingest/streamed-spans.ts";
import { handleTraceIngestBatch } from "../../worker/modules/ingest/trace-consumer.ts";

const TRACE = "0af7651916cd43dd8448eb211c80319c";

// The fields of a span as @sentry/core 11.28.0 serializes it.
function span(id: string, overrides: Record<string, unknown> = {}) {
  return {
    trace_id: TRACE,
    span_id: id,
    parent_span_id: "root",
    name: `span ${id}`,
    start_timestamp: 100.5,
    end_timestamp: 100.75,
    status: "ok",
    is_segment: false,
    attributes: {
      "sentry.op": { value: "db.query", type: "string" },
      "sentry.segment.id": { value: "root", type: "string" },
      "user.email": { value: "someone@example.com", type: "string" },
    },
    ...overrides,
  };
}

const root = (overrides = {}) =>
  span("root", {
    parent_span_id: undefined,
    name: "GET /words",
    is_segment: true,
    start_timestamp: 100,
    end_timestamp: 101,
    attributes: { "sentry.op": { value: "http.server", type: "string" } },
    ...overrides,
  });

Deno.test("a root span becomes a transaction with the spans that arrive beside it", () => {
  const { messages, dropped } = splitStreamedSpans("7", { version: 2, items: [span("a"), root()] });
  assertEquals(dropped, 0);
  assertEquals(messages, [{
    projectId: "7",
    traceId: TRACE,
    sdkEventId: "root",
    name: "GET /words",
    op: "http.server",
    startTimestamp: 100,
    timestamp: 101,
    spans: [{
      span_id: "a",
      parent_span_id: "root",
      op: "db.query",
      description: "span a",
      start_timestamp: 100.5,
      timestamp: 100.75,
      status: "ok",
    }],
    release: null,
    environment: null,
  }]);
  assert(!JSON.stringify(messages).includes("someone@example.com"));
});

Deno.test("spans without their root span are queued under the id of that root span", () => {
  const { messages } = splitStreamedSpans("7", { items: [span("a"), span("b")] });
  assertEquals(messages.length, 1);
  const [batch] = messages;
  assert("kind" in batch);
  assertEquals([batch.segmentId, batch.traceId, batch.spans.length], ["root", TRACE, 2]);
});

Deno.test("many spans are split into messages that fit the queue, and none is lost", () => {
  const items = Array.from({ length: 1_000 }, (_, i) => span(`s${i}`, { name: "é".repeat(400) }));
  const { messages, dropped } = splitStreamedSpans("7", { items: [root(), ...items.slice(1)] });
  assertEquals(dropped, 0);
  assert(messages.length > 1);
  assertEquals(messages.reduce((sum, message) => sum + message.spans.length, 0), 999);
  for (const message of messages) {
    assert(new TextEncoder().encode(JSON.stringify(message)).length < 127_000);
  }
});

Deno.test("incomplete spans are dropped and counted, the rest is kept", () => {
  const bad = [
    null,
    "text",
    span("a", { trace_id: undefined }),
    span("b", { end_timestamp: "soon" }),
    span("c", { attributes: null }),
    span("x".repeat(65)),
  ];
  const { messages, dropped } = splitStreamedSpans("7", { items: [...bad, span("ok")] });
  assertEquals(dropped, bad.length);
  assertEquals(messages.length, 1);
  assertEquals(splitStreamedSpans("7", null), { messages: [], dropped: 0 });
  assertEquals(splitStreamedSpans("7", { items: "no" }), { messages: [], dropped: 0 });
});

Deno.test("secrets are cut out of span names", () => {
  const { messages } = splitStreamedSpans("7", {
    items: [span("a", { name: "GET https://user:hunter2hunter2@example.com/" })],
  });
  assert(!JSON.stringify(messages).includes("hunter2"));
});

Deno.test("a web vital without a pageload is not listed as an operation", () => {
  const vital = root({ attributes: { "sentry.op": { value: "ui.webvital.cls", type: "string" } } });
  assertEquals(splitStreamedSpans("7", { items: [vital] }).messages, []);
});

Deno.test("mergeSpans lists each span once, children under their parent in order of start", () => {
  const stored = (span_id: string, parent_span_id: string, start: number) => ({
    span_id,
    parent_span_id,
    start_timestamp: start,
    timestamp: start + 1,
  });
  const merged = mergeSpans([
    JSON.stringify([stored("a2", "a", 3), stored("a1", "a", 2)]),
    "not json",
    JSON.stringify([stored("b", "root", 2), stored("a", "root", 1), stored("a1", "a", 2)]),
    JSON.stringify([stored("x", "y", 1), stored("y", "x", 1)]),
  ]);
  assertEquals(merged.map((s) => s.span_id), ["a", "a1", "a2", "b", "x", "y"]);
});

Deno.test("mergeSpans keeps the order of spans that start at the same time", () => {
  const spans = ["a", "b", "c"].map((span_id) => ({ span_id, start_timestamp: 1, timestamp: 1 }));
  assertEquals(mergeSpans([JSON.stringify(spans)]).map((s) => s.span_id), ["a", "b", "c"]);
});

Deno.test("the consumer stores a span batch under its own id, so a redelivery adds nothing", async () => {
  const runs: { sql: string; args: unknown[] }[] = [];
  const DB = {
    prepare: (sql: string) => ({
      bind: (...args: unknown[]) => ({
        run: () => Promise.resolve(runs.push({ sql, args })),
      }),
    }),
  } as unknown as D1Database;
  const [body] = splitStreamedSpans("7", { items: [span("a")] }).messages;
  let acks = 0;
  const batch = { messages: [{ body, ack: () => acks++, retry: () => {} }] };
  await handleTraceIngestBatch(
    batch as unknown as Parameters<typeof handleTraceIngestBatch>[0],
    { DB },
  );
  assertEquals(acks, 1);
  assert(runs[0].sql.includes("INSERT INTO span_batches"));
  assert(runs[0].sql.includes("ON CONFLICT(id) DO NOTHING"));
  assertEquals(runs[0].args.slice(1, 4), ["7", TRACE, "root"]);
});

Deno.test("a transaction takes its release and environment from the root span", () => {
  const attributes = (release: unknown) => ({
    "sentry.release": { value: release, type: "string" },
    "sentry.environment": { value: "production", type: "string" },
  });
  const labels = (release: unknown) => {
    const [message] = splitStreamedSpans("7", {
      items: [
        span("a", { attributes: { ...span("a").attributes, ...attributes("child") } }),
        root({ attributes: attributes(release) }),
      ],
    }).messages;
    assert(!("kind" in message));
    return [message.release, message.environment];
  };
  assertEquals(labels("v1.2.3"), ["v1.2.3", "production"]);
  assertEquals(labels(""), [null, "production"]);
  assertEquals(labels("x".repeat(251)), [null, "production"]);
  assertEquals(labels(7), [null, "production"]);
});
