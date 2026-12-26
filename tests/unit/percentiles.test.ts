import { assertEquals } from "@std/assert";
import { DatabaseSync } from "node:sqlite";
import {
  summarizeOperations,
  transactionReleases,
} from "../../worker/modules/ingest/percentiles.ts";
import { open } from "./support/issues-db.ts";

function add(sqlite: DatabaseSync, name: string, durations: number[], project = 50, hoursAgo = 1) {
  durations.forEach((duration, i) => {
    const id = `${project}-${name}-${hoursAgo}-${i}`;
    sqlite.prepare(
      `INSERT INTO transactions (id, project_id, sdk_event_id, trace_id, name, op, duration_ms, start_timestamp, spans_json, started_at)
       VALUES (?, ?, ?, ?, ?, 'http.server', ?, 0, '[]', datetime('now', ?))`,
    ).run(id, project, id, id, name, duration, `-${hoursAgo * 3600 + i} seconds`);
  });
}

Deno.test("operations report percentiles, count and latest transaction, slowest first", async () => {
  const { sqlite, db } = open();
  // Not in order of duration, to tell the latest transaction (the first added) from the others.
  add(sqlite, "ten", [700, 100, 200, 300, 400, 500, 600, 800, 900, 1000]);
  add(sqlite, "five", [30, 10, 20, 50, 40]);
  add(sqlite, "four", [4, 3, 2, 1]);
  add(sqlite, "one", [2000]);
  add(sqlite, "ten", [99_999], 50, 25);
  add(sqlite, "foreign", [5000], 51);

  const all = await summarizeOperations(db, "50");
  assertEquals(all.map((o) => [o.name, o.p50Ms, o.p95Ms, o.count, o.latestTransactionId]), [
    ["one", 2000, 2000, 1, "50-one-1-0"],
    ["ten", 500, 900, 10, "50-ten-1-0"],
    ["five", 20, 40, 5, "50-five-1-0"],
    ["four", 2, 3, 4, "50-four-1-0"],
  ]);
  assertEquals(all[0].op, "http.server");
  assertEquals((await summarizeOperations(db, "50", { limit: 2 })).map((o) => o.name), [
    "one",
    "ten",
  ]);
  sqlite.exec("DELETE FROM transactions");
  assertEquals(await summarizeOperations(db, "50"), []);
});

Deno.test("one release is summarized over everything stored of it", async () => {
  const { sqlite, db } = open();
  add(sqlite, "GET /", [100, 200], 50, 240);
  sqlite.exec("UPDATE transactions SET release = 'v1'");
  add(sqlite, "GET /", [300], 50, 200);
  sqlite.exec("UPDATE transactions SET release = 'v2' WHERE release IS NULL");
  add(sqlite, "GET /", [400], 50, 1); // no release
  add(sqlite, "GET /", [500], 51, 1);
  sqlite.exec("UPDATE transactions SET release = 'foreign' WHERE project_id = 51");

  const summary = async (release: string | null) =>
    (await summarizeOperations(db, "50", { release })).map((o) => [o.p95Ms, o.count]);
  assertEquals(await summary("v1"), [[100, 2]]);
  assertEquals(await summary("v2"), [[300, 1]]);
  assertEquals(await summary(null), [[400, 1]]);
  assertEquals(await summary("foreign"), []);
  assertEquals(await transactionReleases(db, "50"), ["v2", "v1"]);
});
