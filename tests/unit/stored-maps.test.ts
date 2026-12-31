import { assertEquals } from "@std/assert";
import { open } from "./support/issues-db.ts";
import {
  deleteSourceMapUpload,
  listSourceMapUploads,
} from "../../worker/modules/releases/stored-maps.ts";

function setUp() {
  const { sqlite, db } = open();
  const objects = new Map<string, number>([
    ["50/1.0/a", 100],
    ["50/1.0/b", 200],
    ["50//d1", 300],
    ["50/1.0/shared", 50],
  ]);
  const heads: string[] = [];
  const bucket = {
    head: (key: string) => {
      heads.push(key);
      return Promise.resolve(objects.has(key) ? { size: objects.get(key) } : null);
    },
    delete: (keys: string[]) => Promise.resolve(keys.forEach((key) => objects.delete(key))),
  } as unknown as R2Bucket;
  sqlite.exec(`
    INSERT INTO releases (id, project_id, version) VALUES ('r1', 50, '1.0');
    INSERT INTO source_maps (id, project_id, release_id, minified_path_pattern, r2_object_key,
                             uploaded_at, size_bytes, debug_id) VALUES
      ('a', 50, 'r1', 'a.js', '50/1.0/a', '2026-12-01 10:00:00', 100, NULL),
      ('b', 50, 'r1', 'b.js', '50/1.0/b', '2026-12-01 10:00:00', NULL, NULL),
      ('d', 50, NULL, 'd.js', '50//d1', '2026-12-02 10:00:00', 300, 'd1'),
      ('s1', 50, 'r1', 's.js', '50/1.0/shared', '2026-12-03 10:00:00', 50, NULL),
      ('s2', 50, 'r1', 's.js', '50/1.0/shared', '2026-12-04 10:00:00', 50, NULL),
      ('x', 51, NULL, 'x.js', '51//x', '2026-12-05 10:00:00', 999, 'x');
  `);
  return { sqlite, db, bucket, objects, heads };
}

Deno.test("lists the uploads of one project, newest first, with their size", async () => {
  const { db, bucket } = setUp();
  assertEquals(await listSourceMapUploads(db, bucket, "50"), [
    { releaseId: "r1", release: "1.0", uploadedAt: "2026-12-04 10:00:00", files: 1, bytes: 50 },
    { releaseId: "r1", release: "1.0", uploadedAt: "2026-12-03 10:00:00", files: 1, bytes: 50 },
    { releaseId: null, release: null, uploadedAt: "2026-12-02 10:00:00", files: 1, bytes: 300 },
    { releaseId: "r1", release: "1.0", uploadedAt: "2026-12-01 10:00:00", files: 2, bytes: 300 },
  ]);
});

Deno.test("reads a missing size from R2 once and stores it", async () => {
  const { sqlite, db, bucket, heads } = setUp();
  await listSourceMapUploads(db, bucket, "50");
  await listSourceMapUploads(db, bucket, "50");
  assertEquals(heads, ["50/1.0/b"]);
  assertEquals(sqlite.prepare("SELECT size_bytes FROM source_maps WHERE id = 'b'").get(), {
    size_bytes: 200,
  });
});

Deno.test("deletes the maps of an upload without a release, and their objects", async () => {
  const { sqlite, db, bucket, objects } = setUp();
  const deleted = await deleteSourceMapUpload(db, bucket, {
    projectId: "50",
    releaseId: null,
    uploadedAt: "2026-12-02 10:00:00",
    actorSub: "me",
  });
  assertEquals(deleted, 1);
  assertEquals(objects.has("50//d1"), false);
  assertEquals(sqlite.prepare("SELECT COUNT(*) AS n FROM source_maps WHERE id = 'd'").get(), {
    n: 0,
  });
  assertEquals(
    sqlite.prepare("SELECT action FROM audit_log ORDER BY rowid DESC LIMIT 1").get(),
    { action: "source_map.delete_upload" },
  );
});

Deno.test("keeps an object that another upload still uses", async () => {
  const { db, bucket, objects } = setUp();
  await deleteSourceMapUpload(db, bucket, {
    projectId: "50",
    releaseId: "r1",
    uploadedAt: "2026-12-03 10:00:00",
    actorSub: "me",
  });
  assertEquals(objects.has("50/1.0/shared"), true);
});

Deno.test("does not delete the maps of another project", async () => {
  const { db, bucket } = setUp();
  const deleted = await deleteSourceMapUpload(db, bucket, {
    projectId: "50",
    releaseId: null,
    uploadedAt: "2026-12-05 10:00:00",
    actorSub: "me",
  });
  assertEquals(deleted, 0);
});
