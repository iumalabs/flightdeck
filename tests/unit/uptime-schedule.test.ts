import { assertEquals, assertStringIncludes } from "@std/assert";
import { DatabaseSync } from "node:sqlite";
import { runDueUptimeChecks, tickTime } from "../../worker/modules/uptime/schedule.ts";
import { describeTcpError } from "../../worker/modules/uptime/tcp-check.ts";

// Backed by real SQLite, not a hand-written fake: the bug this guards against (issue #145) lived in
// the datetime arithmetic itself.
function makeDb(checks: { id: string; interval: number; nextRunAt: string }[]) {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec("CREATE TABLE checks (id TEXT, interval_seconds INTEGER, next_run_at TEXT)");
  for (const c of checks) {
    sqlite.prepare("INSERT INTO checks VALUES (?, ?, ?)").run(c.id, c.interval, c.nextRunAt);
  }
  const prepare = (sql: string) => ({
    bind: (...args: (string | number)[]) => ({
      all: () => Promise.resolve({ results: sqlite.prepare(sql).all(...args) }),
      run: () => Promise.resolve(sqlite.prepare(sql).run(...args)),
    }),
  });
  const batch = (statements: { run: () => Promise<unknown> }[]) =>
    Promise.all(statements.map((s) => s.run()));
  return { DB: { prepare, batch } as unknown as D1Database };
}

const START = Date.UTC(2026, 7, 28, 18, 0, 0);

async function simulate(intervalSeconds: number, minutes: number): Promise<number[]> {
  const env = makeDb([{ id: "c1", interval: intervalSeconds, nextRunAt: "2026-08-28 17:59:38" }]);
  const ranAtMinute: number[] = [];
  for (let minute = 0; minute < minutes; minute++) {
    // Ticks arrive late by a varying amount, as they do in production.
    const scheduledTime = START + minute * 60_000 + (minute % 3) * 700;
    await runDueUptimeChecks(env, scheduledTime, () => {
      ranAtMinute.push(minute);
      return Promise.resolve(null);
    });
  }
  return ranAtMinute;
}

Deno.test("a 60s check runs on every one-minute tick", async () => {
  assertEquals(await simulate(60, 6), [0, 1, 2, 3, 4, 5]);
});

Deno.test("a 5-minute check runs on every fifth tick", async () => {
  assertEquals(await simulate(300, 11), [0, 5, 10]);
});

Deno.test("tickTime matches SQLite's datetime() format", () => {
  assertEquals(tickTime(START + 59_999), "2026-08-28 18:00:00");
});

Deno.test("one failing check does not stop the others", async () => {
  const env = makeDb(
    ["a", "b", "c"].map((id) => ({ id, interval: 60, nextRunAt: "2026-08-28 17:00:00" })),
  );
  const completed: string[] = [];
  await runDueUptimeChecks(env, START, (_env, id) => {
    if (id === "a") return Promise.reject(new Error("boom"));
    completed.push(id);
    return Promise.resolve(null);
  });
  assertEquals(completed, ["b", "c"]);
});

Deno.test("a destination the platform refuses is not described as an outage", () => {
  const raw = "proxy request failed, cannot connect to the specified address";
  assertStringIncludes(describeTcpError(new Error(raw)), "use an HTTP check instead");
  assertEquals(describeTcpError(new Error("connection timed out")), "connection timed out");
});
