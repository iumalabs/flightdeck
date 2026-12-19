import { assertEquals } from "@std/assert";
import { DatabaseSync } from "node:sqlite";
import { deleteReleaseForProject } from "../../worker/modules/releases/routes.ts";

Deno.test("deleting a release removes everything that references it, and nothing else (issue #147)", async () => {
  const sqlite = new DatabaseSync(":memory:"); // enforces foreign keys, like D1
  const migrations = new URL("../../worker/db/migrations/", import.meta.url);
  const files = [...Deno.readDirSync(migrations)].map((entry) => entry.name).sort();
  for (const file of files) sqlite.exec(Deno.readTextFileSync(new URL(file, migrations)));
  sqlite.exec("INSERT INTO users (sub, email, idp) VALUES ('u', 'u@example.com', 'test')");
  for (const id of ["gone", "kept"]) {
    sqlite.exec(`
      INSERT INTO releases (id, project_id, version) VALUES ('${id}', 1, '${id}');
      INSERT INTO source_maps (id, project_id, release_id, minified_path_pattern, r2_object_key)
        VALUES ('m-${id}', 1, '${id}', '~/a.js', '1/${id}/a');
      INSERT INTO release_health (project_id, release_id, environment, date)
        VALUES (1, '${id}', 'production', '2026-12-19');
      INSERT INTO release_health_users (project_id, release_id, environment, date, did)
        VALUES (1, '${id}', 'production', '2026-12-19', 'd');
      INSERT INTO release_commits (id, release_id, sha) VALUES ('c-${id}', '${id}', 'abc');
      INSERT INTO deploys (id, release_id, environment, deployed_at)
        VALUES ('d-${id}', '${id}', 'production', '2026-12-19');
      INSERT INTO issues (id, project_id, fingerprint, title, status, resolved_release_id, resolved_mode)
        VALUES ('i-${id}', 1, '${id}', 'Boom', 'resolved', '${id}', 'next');
    `);
  }

  const bind = (sql: string) => (...args: string[]) => ({
    first: () => Promise.resolve(sqlite.prepare(sql).get(...args) ?? null),
    all: () => Promise.resolve({ results: sqlite.prepare(sql).all(...args) }),
    run: () => Promise.resolve(sqlite.prepare(sql).run(...args)),
  });
  const db = {
    prepare: (sql: string) => ({ bind: bind(sql) }),
    batch: async (statements: { run: () => Promise<unknown> }[]) => {
      for (const statement of statements) await statement.run();
    },
  } as unknown as D1Database;
  const deleted: string[] = [];
  const bucket = {
    delete: (keys: string[]) => Promise.resolve(void deleted.push(...keys)),
  } as unknown as R2Bucket;

  await deleteReleaseForProject(db, bucket, "1", "gone", "u");

  const column = (sql: string) => sqlite.prepare(sql).all().map((row) => Object.values(row)[0]);
  assertEquals(column("SELECT id FROM releases"), ["kept"]);
  for (
    const table of [
      "source_maps",
      "release_health",
      "release_health_users",
      "release_commits",
      "deploys",
    ]
  ) {
    assertEquals(column(`SELECT release_id FROM ${table}`), ["kept"], table);
  }
  assertEquals(deleted, ["1/gone/a"]);
  assertEquals(
    sqlite.prepare("SELECT status, resolved_release_id, resolved_mode FROM issues ORDER BY id")
      .all()
      .map((row) => Object.values(row)),
    [["resolved", null, null], ["resolved", "kept", "next"]],
  );
  assertEquals(column("SELECT action FROM audit_log"), ["release.delete"]);
  sqlite.close();
});
