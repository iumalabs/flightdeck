import { assertEquals } from "@std/assert";
import { DatabaseSync } from "node:sqlite";
import { LOG_RETENTION_DAYS, pruneOldLogBatches } from "../../worker/modules/ingest/retention.ts";
import {
  RETENTION_DAYS,
  TRANSACTION_RETENTION_DAYS,
} from "../../worker/modules/ingest/retention.ts";

interface FakeRow {
  id: string;
  r2_object_key: string;
}

class FakeLogsD1 {
  batchCalls: string[][] = [];
  #rows: FakeRow[];
  constructor(rows: FakeRow[]) {
    this.#rows = rows;
  }
  prepare = (_sql: string) => ({
    bind: (..._args: unknown[]) => ({
      all: () => Promise.resolve({ results: this.#rows }),
    }),
  });
  batch = (statements: { sql?: string }[]) => {
    // Each "statement" here is the object returned by prepare().bind() in pruneOldLogBatches —
    // record enough to assert against without needing a real D1PreparedStatement shape.
    this.batchCalls.push(statements.map((_s, i) => `stmt${i}`));
    return Promise.resolve([]);
  };
}

class FakeLogsR2 {
  deleted: string[] = [];
  delete = (keys: string[]) => {
    this.deleted.push(...keys);
    return Promise.resolve();
  };
}

Deno.test("pruneOldLogBatches deletes the R2 object for every pruned batch", async () => {
  const db = new FakeLogsD1([
    { id: "b1", r2_object_key: "demo/2026/08/01/00/b1.ndjson" },
    { id: "b2", r2_object_key: "demo/2026/08/01/00/b2.ndjson" },
  ]);
  const bucket = new FakeLogsR2();
  await pruneOldLogBatches(db as unknown as D1Database, bucket as unknown as R2Bucket);
  assertEquals(bucket.deleted.sort(), [
    "demo/2026/08/01/00/b1.ndjson",
    "demo/2026/08/01/00/b2.ndjson",
  ]);
});

// Real SQLite with the real schema and foreign keys on, as in D1: the delete order matters
// (issue #174), and a hand-written fake accepts any.
Deno.test("pruneOldLogBatches removes an expired batch with its search entry and trace links", async () => {
  const sqlite = new DatabaseSync(":memory:", { enableForeignKeyConstraints: true });
  const migrations = new URL("../../worker/db/migrations/", import.meta.url);
  const files = [...Deno.readDirSync(migrations)].map((entry) => entry.name).sort();
  for (const file of files) sqlite.exec(Deno.readTextFileSync(new URL(file, migrations)));
  for (const [id, age] of [["old", "-8 days"], ["fresh", "-6 days"]]) {
    sqlite.prepare(
      `INSERT INTO log_batches
         (id, project_id, r2_object_key, started_at, ended_at, record_count, levels_present, received_at)
       VALUES (?1, (SELECT min(id) FROM projects), 'key-' || ?1, '', '', 1, 'info', datetime('now', ?2))`,
    ).run(id, age);
    sqlite.prepare("INSERT INTO log_batches_fts (search_text, batch_id) VALUES ('text', ?)").run(
      id,
    );
    sqlite.prepare("INSERT INTO log_batch_traces (batch_id, trace_id) VALUES (?, 't')").run(id);
  }
  const db = {
    prepare: (sql: string) => ({
      bind: (...args: string[]) => ({
        all: () => Promise.resolve({ results: sqlite.prepare(sql).all(...args) }),
        run: () => sqlite.prepare(sql).run(...args),
      }),
    }),
    batch: (statements: { run: () => unknown }[]) =>
      Promise.resolve().then(() => statements.map((statement) => statement.run())),
  };
  const bucket = new FakeLogsR2();
  try {
    const pruned = await pruneOldLogBatches(
      db as unknown as D1Database,
      bucket as unknown as R2Bucket,
    );
    assertEquals(pruned, 1);
    assertEquals(bucket.deleted, ["key-old"]);
    const left = (sql: string) => sqlite.prepare(sql).all().map((row) => row.id);
    assertEquals(left("SELECT id FROM log_batches"), ["fresh"]);
    assertEquals(left("SELECT batch_id AS id FROM log_batches_fts"), ["fresh"]);
    assertEquals(left("SELECT batch_id AS id FROM log_batch_traces"), ["fresh"]);
  } finally {
    sqlite.close();
  }
});

Deno.test("pruneOldLogBatches returns 0 and skips R2/D1 writes when nothing is old enough", async () => {
  const db = new FakeLogsD1([]);
  const bucket = new FakeLogsR2();
  const deleted = await pruneOldLogBatches(
    db as unknown as D1Database,
    bucket as unknown as R2Bucket,
  );
  assertEquals(deleted, 0);
  assertEquals(bucket.deleted, []);
  assertEquals(db.batchCalls.length, 0);
});

Deno.test("pruneOldLogBatches returns the number of batches pruned", async () => {
  const db = new FakeLogsD1([
    { id: "b1", r2_object_key: "k1" },
    { id: "b2", r2_object_key: "k2" },
    { id: "b3", r2_object_key: "k3" },
  ]);
  const bucket = new FakeLogsR2();
  const deleted = await pruneOldLogBatches(
    db as unknown as D1Database,
    bucket as unknown as R2Bucket,
  );
  assertEquals(deleted, 3);
});

Deno.test("LOG_RETENTION_DAYS is the shortest window of any module (shorter than events and transactions)", () => {
  assertEquals(LOG_RETENTION_DAYS < TRANSACTION_RETENTION_DAYS, true);
  assertEquals(LOG_RETENTION_DAYS < RETENTION_DAYS, true);
});

Deno.test("pruneOldLogBatches never binds more parameters than D1 allows", async () => {
  const rows = Array.from({ length: 250 }, (_, i) => ({ id: `b${i}`, r2_object_key: `k${i}` }));
  const boundCounts: number[] = [];
  const db = {
    prepare: (_sql: string) => ({
      bind: (...args: unknown[]) => {
        boundCounts.push(args.length);
        return { all: () => Promise.resolve({ results: rows }) };
      },
    }),
    batch: () => Promise.resolve([]),
  };
  const bucket = new FakeLogsR2();
  const pruned = await pruneOldLogBatches(
    db as unknown as D1Database,
    bucket as unknown as R2Bucket,
  );
  assertEquals(pruned, 250);
  assertEquals(bucket.deleted.length, 250);
  assertEquals(Math.max(...boundCounts) <= 100, true);
});
