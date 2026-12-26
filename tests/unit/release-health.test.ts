import { assertEquals } from "@std/assert";
import {
  computeCrashFreeRate,
  extractSessionOutcomes,
  foldOutcomesIntoCounters,
  RELEASE_HEALTH_USERS_CAP,
  shouldTrackDistinctUser,
} from "../../worker/modules/ingest/release-health.ts";

Deno.test("extractSessionOutcomes parses a single 'session' item with its did", () => {
  const outcomes = extractSessionOutcomes("session", {
    sid: "s1",
    init: true,
    did: "user-1",
    status: "crashed",
    started: "2026-08-22T10:00:00Z",
    attrs: { release: "1.0.0", environment: "production" },
  });
  assertEquals(outcomes, [
    {
      release: "1.0.0",
      environment: "production",
      date: "2026-08-22",
      status: "crashed",
      did: "user-1",
      count: 1,
      sid: "s1",
      isUpdate: false,
    },
  ]);
});

Deno.test("extractSessionOutcomes parses a 'sessions' aggregate batch, one counted outcome per status, did null", () => {
  const outcomes = extractSessionOutcomes("sessions", {
    attrs: { release: "1.0.0", environment: "production" },
    aggregates: [{ started: "2026-08-22T00:00:00Z", exited: 3, errored: 1, crashed: 1 }],
  });
  assertEquals(outcomes.map((o) => [o.status, o.count]), [
    ["exited", 3],
    ["errored", 1],
    ["crashed", 1],
  ]);
  assertEquals(outcomes.every((o) => o.did === null), true);
});

Deno.test("extractSessionOutcomes returns [] when release is missing (can't attribute health data)", () => {
  assertEquals(extractSessionOutcomes("session", { status: "exited" }), []);
  assertEquals(
    extractSessionOutcomes("sessions", { aggregates: [{ started: "x", exited: 1 }] }),
    [],
  );
});

Deno.test("foldOutcomesIntoCounters folds a known distribution into correct daily counters", () => {
  const outcomes = [
    {
      release: "1.0.0",
      environment: "production",
      date: "2026-08-22",
      status: "exited" as const,
      did: null,
      count: 1,
    },
    {
      release: "1.0.0",
      environment: "production",
      date: "2026-08-22",
      status: "exited" as const,
      did: null,
      count: 1,
    },
    {
      release: "1.0.0",
      environment: "production",
      date: "2026-08-22",
      status: "crashed" as const,
      did: null,
      count: 1,
    },
    {
      release: "1.0.0",
      environment: "production",
      date: "2026-08-22",
      status: "errored" as const,
      did: null,
      count: 1,
    },
    // A different environment must NOT be folded into the same bucket.
    {
      release: "1.0.0",
      environment: "staging",
      date: "2026-08-22",
      status: "exited" as const,
      did: null,
      count: 1,
    },
  ];
  const buckets = foldOutcomesIntoCounters(outcomes);
  const prod = buckets.get("1.0.0|production|2026-08-22");
  assertEquals(prod, {
    release: "1.0.0",
    environment: "production",
    date: "2026-08-22",
    sessionsTotal: 4,
    sessionsCrashed: 1,
    sessionsErrored: 1,
  });
  assertEquals(buckets.get("1.0.0|staging|2026-08-22")?.sessionsTotal, 1);
});

Deno.test("computeCrashFreeRate against a known distribution matches the standard definition", () => {
  // 100 sessions, 5 crashed -> 95% crash-free.
  assertEquals(computeCrashFreeRate(100, 5), 95);
});

Deno.test("computeCrashFreeRate returns null (not 0) with no data yet, per spec FR-006", () => {
  assertEquals(computeCrashFreeRate(0, 0), null);
});

Deno.test("computeCrashFreeRate is 100 when nothing has crashed", () => {
  assertEquals(computeCrashFreeRate(10, 0), 100);
});

Deno.test("shouldTrackDistinctUser allows tracking below the cap", () => {
  assertEquals(shouldTrackDistinctUser(0), true);
  assertEquals(shouldTrackDistinctUser(RELEASE_HEALTH_USERS_CAP - 1), true);
});

Deno.test("shouldTrackDistinctUser skips tracking at and beyond the cap", () => {
  assertEquals(shouldTrackDistinctUser(RELEASE_HEALTH_USERS_CAP), false);
  assertEquals(shouldTrackDistinctUser(RELEASE_HEALTH_USERS_CAP + 1), false);
});

Deno.test("extractSessionOutcomes never expands a client-supplied count into objects", () => {
  const outcomes = extractSessionOutcomes("sessions", {
    attrs: { release: "1.0.0" },
    aggregates: [{ started: "2026-08-22T00:00:00Z", exited: 1e15, crashed: -4 }],
  });
  assertEquals(outcomes.map((o) => [o.status, o.count]), [["exited", 1_000_000]]);
});

Deno.test("a session with status 'unhandled' counts as crashed (issue #224)", () => {
  const attrs = { release: "1.0.0", environment: "production" };
  const started = "2026-08-22T10:00:00Z";
  // The item @sentry/react 11.29.0 sends after an uncaught error.
  const single = extractSessionOutcomes("session", {
    sid: "s1",
    init: false,
    status: "unhandled",
    errors: 1,
    started,
    attrs,
  });
  assertEquals(single.map((o) => [o.status, o.count]), [["crashed", 1]]);

  const batch = extractSessionOutcomes("sessions", {
    attrs,
    aggregates: [{ started, exited: 3, crashed: 1, unhandled: 2 }],
  });
  assertEquals(batch.map((o) => [o.status, o.count]), [["exited", 3], ["crashed", 3]]);
});
