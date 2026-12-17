import { assertEquals } from "@std/assert";
import { formatDuration } from "../../app/lib/format.ts";

Deno.test("durations use the two largest units that matter", () => {
  const minute = 60_000;
  assertEquals(formatDuration(0), "0 ms");
  assertEquals(formatDuration(340.4), "340 ms");
  assertEquals(formatDuration(1_250), "1.3 s");
  assertEquals(formatDuration(5 * minute), "5 min");
  assertEquals(formatDuration(60 * minute), "1 h");
  assertEquals(formatDuration(135 * minute), "2 h 15 min");
  assertEquals(formatDuration(26 * 60 * minute), "1 d 2 h");
});
