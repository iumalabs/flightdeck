import { assertEquals } from "@std/assert";
import { DatabaseSync } from "node:sqlite";
import {
  CHECK_RUN_RETENTION_DAYS,
  pruneOldCheckRuns,
  pruneOldEvents,
  pruneOldFeedback,
  pruneOldReleaseUsers,
  pruneOldSpanBatches,
  pruneOldTransactions,
  RETENTION_DAYS,
  TRANSACTION_RETENTION_DAYS,
} from "../../worker/modules/ingest/retention.ts";

class FakeD1 {
  lastSql: string | null = null;
  lastBinding: unknown = null;
  #changes: number;
  constructor(changes: number) {
    this.#changes = changes;
  }
  prepare = (sql: string) => {
    this.lastSql = sql;
    return {
      bind: (...args: unknown[]) => {
        this.lastBinding = args[0];
        return { run: () => Promise.resolve({ meta: { changes: this.#changes } }) };
      },
    };
  };
}

Deno.test("pruneOldEvents deletes from the events table only, never issues", async () => {
  const db = new FakeD1(0);
  await pruneOldEvents(db as unknown as D1Database);
  assertEquals(db.lastSql?.includes("DELETE FROM events"), true);
  assertEquals(db.lastSql?.toLowerCase().includes("issues"), false);
});

Deno.test("pruneOldEvents binds the configured retention window as a negative-day offset", async () => {
  const db = new FakeD1(0);
  await pruneOldEvents(db as unknown as D1Database);
  assertEquals(db.lastBinding, `-${RETENTION_DAYS} days`);
});

Deno.test("pruneOldEvents returns the number of rows deleted", async () => {
  const db = new FakeD1(7) as unknown as D1Database;
  const deleted = await pruneOldEvents(db);
  assertEquals(deleted, 7);
});

Deno.test("pruneOldEvents returns 0 when nothing was old enough to delete", async () => {
  const db = new FakeD1(0) as unknown as D1Database;
  const deleted = await pruneOldEvents(db);
  assertEquals(deleted, 0);
});

// specs/003-distributed-tracing research.md §8: transactions get their own, shorter window — a
// separate function/query from pruneOldEvents, never touching the events table.
Deno.test("pruneOldTransactions deletes from the transactions table only, never events", async () => {
  const db = new FakeD1(0);
  await pruneOldTransactions(db as unknown as D1Database);
  assertEquals(db.lastSql?.includes("DELETE FROM transactions"), true);
  assertEquals(db.lastSql?.toLowerCase().includes("events"), false);
});

Deno.test("pruneOldTransactions binds its own, shorter retention window", async () => {
  const db = new FakeD1(0);
  await pruneOldTransactions(db as unknown as D1Database);
  assertEquals(db.lastBinding, `-${TRANSACTION_RETENTION_DAYS} days`);
  assertEquals(TRANSACTION_RETENTION_DAYS < RETENTION_DAYS, true);
});

Deno.test("pruneOldTransactions returns the number of rows deleted", async () => {
  const db = new FakeD1(4) as unknown as D1Database;
  const deleted = await pruneOldTransactions(db);
  assertEquals(deleted, 4);
});

// specs/006-uptime-monitoring research.md §5: check_runs gets its own bounded window, `checks`/
// `incidents` are NOT pruned (data-model.md) — this function touches check_runs only.
Deno.test("pruneOldCheckRuns deletes from the check_runs table only, never checks or incidents", async () => {
  const db = new FakeD1(0);
  await pruneOldCheckRuns(db as unknown as D1Database);
  assertEquals(db.lastSql?.includes("DELETE FROM check_runs"), true);
  assertEquals(db.lastSql?.toLowerCase().includes("incidents"), false);
});

Deno.test("pruneOldCheckRuns binds its own 30-day retention window", async () => {
  const db = new FakeD1(0);
  await pruneOldCheckRuns(db as unknown as D1Database);
  assertEquals(db.lastBinding, `-${CHECK_RUN_RETENTION_DAYS} days`);
});

Deno.test("pruneOldCheckRuns returns the number of rows deleted", async () => {
  const db = new FakeD1(9) as unknown as D1Database;
  const deleted = await pruneOldCheckRuns(db);
  assertEquals(deleted, 9);
});

Deno.test("feedback and per-user release health expire with events, session totals stay (issue #164)", async () => {
  const sqlite = new DatabaseSync(":memory:");
  const migrations = new URL("../../worker/db/migrations/", import.meta.url);
  const files = [...Deno.readDirSync(migrations)].map((entry) => entry.name).sort();
  for (const file of files) sqlite.exec(Deno.readTextFileSync(new URL(file, migrations)));
  sqlite.exec("INSERT INTO releases (id, project_id, version) VALUES ('r', 1, '1.0.0')");
  for (const [id, days] of [["old", 91], ["fresh", 89]] as const) {
    const age = `-${days} days`;
    sqlite.prepare(
      `INSERT INTO feedback (id, project_id, message, source, received_at)
       VALUES (?, 1, 'hi', 'user_report', datetime('now', ?))`,
    ).run(id, age);
    sqlite.prepare(
      "INSERT INTO release_health_users VALUES (1, 'r', 'production', date('now', ?), ?, 0)",
    ).run(age, id);
    sqlite.prepare(
      "INSERT INTO release_health VALUES (1, 'r', 'production', date('now', ?), 5, 0, 0)",
    ).run(age);
  }
  const db = {
    prepare: (sql: string) => ({
      bind: (...args: string[]) => ({
        run: () => Promise.resolve({ meta: sqlite.prepare(sql).run(...args) }),
      }),
    }),
  } as unknown as D1Database;

  assertEquals(await pruneOldFeedback(db), 1);
  assertEquals(await pruneOldReleaseUsers(db), 1);
  const column = (sql: string) => sqlite.prepare(sql).all().map((row) => row.value);
  assertEquals(column("SELECT id AS value FROM feedback"), ["fresh"]);
  assertEquals(column("SELECT did AS value FROM release_health_users"), ["fresh"]);
  assertEquals(column("SELECT COUNT(*) AS value FROM release_health"), [2]);
  sqlite.close();
});

Deno.test("pruneOldSpanBatches keeps streamed spans as long as transactions", async () => {
  const db = new FakeD1(0);
  await pruneOldSpanBatches(db as unknown as D1Database);
  assertEquals(db.lastSql?.includes("DELETE FROM span_batches"), true);
  assertEquals(db.lastBinding, `-${TRANSACTION_RETENTION_DAYS} days`);
});
