import { assertEquals } from "@std/assert";
import { formatBytes, formatRelative, parseUtc, plural } from "../../app/lib/format.ts";

Deno.test("parseUtc reads a SQLite datetime as UTC, not local time", () => {
  assertEquals(parseUtc("2026-08-28 18:00:38").toISOString(), "2026-08-28T18:00:38.000Z");
});

Deno.test("parseUtc keeps an explicit zone and accepts epoch seconds", () => {
  assertEquals(parseUtc("2026-08-28T18:00:00+02:00").toISOString(), "2026-08-28T16:00:00.000Z");
  assertEquals(parseUtc("2026-08-28T18:00:00Z").toISOString(), "2026-08-28T18:00:00.000Z");
  assertEquals(parseUtc(1_700_000_000.5).getTime(), 1_700_000_000_500);
});

Deno.test("formatRelative rounds down to the largest whole unit", () => {
  const now = Date.parse("2026-08-28T18:00:00Z");
  assertEquals(formatRelative("2026-08-28 17:59:30", now), "just now");
  assertEquals(formatRelative("2026-08-28 16:01:00", now), "1 hr. ago");
  assertEquals(formatRelative("2026-08-25 18:00:00", now), "3 days ago");
  assertEquals(formatRelative("not a date", now), "unknown");
});

Deno.test("plural agrees with the count", () => {
  assertEquals(plural(1, "event"), "1 event");
  assertEquals(plural(0, "event"), "0 events");
  assertEquals(plural(1500, "event"), "1.5K events");
});

Deno.test("formatBytes uses decimal units with at most one decimal", () => {
  assertEquals(formatBytes(512), "512 B");
  assertEquals(formatBytes(1_400), "1.4 kB");
  assertEquals(formatBytes(5_000_000), "5.0 MB");
  assertEquals(formatBytes(23_456_789), "23 MB");
  assertEquals(formatBytes(999_999_999), "1000 MB");
});
