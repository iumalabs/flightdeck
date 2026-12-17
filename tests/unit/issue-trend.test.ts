import { assertEquals } from "@std/assert";
import { fillTrend, TREND_DAYS } from "../../worker/modules/issues/trend.ts";

Deno.test("fillTrend returns every day up to today, oldest first, with gaps as zero", () => {
  const now = new Date("2026-03-01T00:30:00Z");
  assertEquals(fillTrend(new Map([["2026-02-28", 4], ["2026-03-01", 1]]), now, 3), [
    { date: "2026-02-27", count: 0 },
    { date: "2026-02-28", count: 4 },
    { date: "2026-03-01", count: 1 },
  ]);
});

Deno.test("fillTrend ignores days outside the window", () => {
  const trend = fillTrend(new Map([["2020-01-01", 9]]), new Date("2026-03-01T12:00:00Z"));
  assertEquals(trend.length, TREND_DAYS);
  assertEquals(trend.every((point) => point.count === 0), true);
});
