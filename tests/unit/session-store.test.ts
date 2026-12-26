import { assertEquals } from "@std/assert";
import { DatabaseSync } from "node:sqlite";
import { extractSessionOutcomes } from "../../worker/modules/ingest/release-health.ts";
import { pruneOldCrashedSessions } from "../../worker/modules/ingest/retention.ts";
import { recordSessions } from "../../worker/modules/ingest/session-store.ts";

function openDb() {
  const sqlite = new DatabaseSync(":memory:");
  const migrations = new URL("../../worker/db/migrations/", import.meta.url);
  const files = [...Deno.readDirSync(migrations)].map((entry) => entry.name).sort();
  for (const file of files) sqlite.exec(Deno.readTextFileSync(new URL(file, migrations)));
  const db = {
    prepare: (sql: string) => ({
      bind: (...args: (string | number | null)[]) => ({
        run: () => Promise.resolve({ meta: sqlite.prepare(sql).run(...args) }),
        first: () => Promise.resolve(sqlite.prepare(sql).get(...args) ?? null),
      }),
    }),
  } as unknown as D1Database;
  return { sqlite, db };
}

const session = (sid: string, init: boolean, status: string, errors = 0) => ({
  sid,
  init,
  status,
  errors,
  did: "user-1",
  started: "2026-12-19T10:00:00Z",
  attrs: { release: "1.0.0", environment: "production" },
});

// The exact items @sentry/browser 10.78.1 sends for three page views: one healthy, one with a
// handled error, one that crashes.
Deno.test("session updates do not count as new sessions, and a crash counts once (issue #163)", async () => {
  const { sqlite, db } = openDb();
  const items = [
    session("a", true, "ok"),
    session("a", false, "exited"),
    session("b", true, "ok"),
    session("b", false, "ok", 1),
    session("b", false, "exited", 1),
    session("c", true, "ok"),
    session("c", false, "crashed", 1),
    session("c", false, "crashed", 1),
  ];
  for (const item of items) await recordSessions(db, "1", extractSessionOutcomes("session", item));

  const health = sqlite.prepare("SELECT sessions_total, sessions_crashed FROM release_health")
    .all();
  assertEquals(health.map((row) => ({ ...row })), [{ sessions_total: 3, sessions_crashed: 1 }]);
  const users = sqlite.prepare("SELECT did, crashed FROM release_health_users").all();
  assertEquals(users.map((row) => ({ ...row })), [{ did: "user-1", crashed: 1 }]);

  assertEquals(await pruneOldCrashedSessions(db), 0);
  sqlite.exec("UPDATE crashed_sessions SET received_at = datetime('now', '-8 days')");
  assertEquals(await pruneOldCrashedSessions(db), 1);
  sqlite.close();
});

Deno.test("a pre-aggregated batch is counted in full", async () => {
  const { sqlite, db } = openDb();
  const batch = {
    attrs: { release: "1.0.0", environment: "production" },
    aggregates: [{ started: "2026-12-19T10:00:00Z", exited: 8, errored: 1, crashed: 1 }],
  };
  for (let i = 0; i < 2; i++) {
    await recordSessions(db, "1", extractSessionOutcomes("sessions", batch));
  }
  const health = sqlite.prepare("SELECT sessions_total, sessions_crashed FROM release_health")
    .get();
  assertEquals({ ...health }, { sessions_total: 20, sessions_crashed: 2 });
  sqlite.close();
});

Deno.test("an unhandled session reported twice counts as one crash (issue #224)", async () => {
  const { sqlite, db } = openDb();
  const items = [
    session("a", true, "ok"),
    session("a", false, "unhandled", 1),
    session("a", false, "unhandled", 1),
  ];
  for (const item of items) await recordSessions(db, "1", extractSessionOutcomes("session", item));

  const health = sqlite.prepare(
    "SELECT sessions_total, sessions_crashed, sessions_errored FROM release_health",
  ).all();
  assertEquals(health.map((row) => ({ ...row })), [
    { sessions_total: 1, sessions_crashed: 1, sessions_errored: 0 },
  ]);
  sqlite.close();
});
