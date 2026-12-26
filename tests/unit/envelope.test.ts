import { assertEquals } from "@std/assert";
import {
  isEventItem,
  isSpanItem,
  parseEnvelope,
  parseEventPayload,
  skippedItemTypes,
} from "../../worker/modules/ingest/envelope.ts";

function bytesOf(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

Deno.test("parseEnvelope parses a single-event envelope", () => {
  const payload = `{"message":"hello world"}`;
  const body = [
    `{"event_id":"9ec79c33ec9942ab8353589fcb2e04dc"}`,
    `{"type":"event","length":${bytesOf(payload).length}}`,
    payload,
  ].join("\n");

  const parsed = parseEnvelope(bytesOf(body));
  assertEquals(parsed?.header.event_id, "9ec79c33ec9942ab8353589fcb2e04dc");
  assertEquals(parsed?.items.length, 1);
  assertEquals(isEventItem(parsed!.items[0]), true);
  assertEquals(parseEventPayload(parsed!.items[0]), { message: "hello world" });
});

Deno.test("parseEnvelope skips unrecognized item types using their length header", () => {
  const sessionPayload = `{"sid":"abc"}`;
  const eventPayload = `{"message":"hi"}`;
  const body = [
    `{"event_id":"x"}`,
    `{"type":"session","length":${bytesOf(sessionPayload).length}}`,
    sessionPayload,
    `{"type":"event","length":${bytesOf(eventPayload).length}}`,
    eventPayload,
  ].join("\n");

  const parsed = parseEnvelope(bytesOf(body));
  assertEquals(parsed?.items.length, 2);
  assertEquals(isEventItem(parsed!.items[0]), false);
  assertEquals(isEventItem(parsed!.items[1]), true);
  assertEquals(parseEventPayload(parsed!.items[1]), { message: "hi" });
});

Deno.test("parseEnvelope handles a header-only envelope with no items", () => {
  const parsed = parseEnvelope(bytesOf(`{"event_id":"x"}`));
  assertEquals(parsed?.items.length, 0);
});

Deno.test("parseEnvelope returns null for an unparseable header", () => {
  const parsed = parseEnvelope(bytesOf(`not json\n{"type":"event","length":2}\n{}`));
  assertEquals(parsed, null);
});

Deno.test("parseEnvelope returns null for a truncated body (length overruns)", () => {
  const body = [`{"event_id":"x"}`, `{"type":"event","length":9999}`, `{"message":"hi"}`].join(
    "\n",
  );
  const parsed = parseEnvelope(bytesOf(body));
  assertEquals(parsed, null);
});

Deno.test("parseEnvelope returns null for an item header with no terminating newline", () => {
  const body = `{"event_id":"x"}\n{"type":"event","length":2}`;
  const parsed = parseEnvelope(bytesOf(body));
  assertEquals(parsed, null);
});

Deno.test("parseEnvelope rejects an item length that would not move the cursor forward", () => {
  for (const length of [-30, -1, 0.5]) {
    assertEquals(parseEnvelope(bytesOf(`{}\n{"type":"event","length":${length}}\n{}`)), null);
  }
});

Deno.test("skippedItemTypes names each unhandled type once and never repeats client input", () => {
  const items = (...types: unknown[]) =>
    types.map((type) => ({ header: { type }, payload: new Uint8Array() }));

  assertEquals(
    skippedItemTypes(
      items("event", "transaction", "log", "session", "sessions", "feedback", "client_report"),
    ),
    [],
  );
  assertEquals(skippedItemTypes(items("event", "span", "span", "replay_event")), [
    "span",
    "replay_event",
  ]);
  assertEquals(
    skippedItemTypes(items("user@example.com", "line\nbreak", "a".repeat(33), 7, undefined)),
    ["(unrecognized)"],
  );
});

Deno.test("isSpanItem accepts a batch of streamed spans, not the single span of older SDKs", () => {
  const item = (header: Record<string, unknown>) => ({ header, payload: new Uint8Array() });
  const streamed = item({
    type: "span",
    item_count: 2,
    content_type: "application/vnd.sentry.items.span.v2+json",
  });
  assertEquals(isSpanItem(streamed), true);
  assertEquals(skippedItemTypes([streamed]), []);
  assertEquals(isSpanItem(item({ type: "span" })), false);
  assertEquals(skippedItemTypes([item({ type: "span" })]), ["span"]);
});
