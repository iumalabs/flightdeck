import { assert, assertEquals } from "@std/assert";
import { timeAxis } from "../../app/shell/time-axis.ts";

const labels = (ms: number) => timeAxis(ms).ticks.map((tick) => tick.label);

Deno.test("ticks are round numbers in one unit that fits the length", () => {
  assertEquals(labels(500), ["0 ms", "100 ms", "200 ms", "300 ms", "400 ms", "500 ms"]);
  assertEquals(labels(1380), ["0 s", "0.5 s", "1 s"]);
  assertEquals(labels(42_000), ["0 s", "10 s", "20 s", "30 s", "40 s"]);
  assertEquals(labels(150_000), ["0 min", "0.5 min", "1 min", "1.5 min", "2 min", "2.5 min"]);
  assertEquals(labels(0.3), ["0 ms", "0.1 ms", "0.2 ms", "0.3 ms"]);
});

Deno.test("ticks stay on the axis, evenly spaced and few, for any length", () => {
  for (let ms = 0.01; ms < 1e9; ms *= 1.37) {
    const { ticks, stepPercent } = timeAxis(ms);
    assert(ticks.length >= 2 && ticks.length <= 6, `${ms}: ${ticks.length} ticks`);
    assertEquals(new Set(ticks.map((tick) => tick.label)).size, ticks.length);
    ticks.forEach((tick, i) => {
      assert(tick.percent <= 100);
      assert(Math.abs(tick.percent - i * stepPercent) < 0.2);
    });
  }
});

Deno.test("a trace without a usable length has a single tick", () => {
  for (const ms of [0, -1, NaN]) assertEquals(labels(ms), ["0 ms"]);
});
