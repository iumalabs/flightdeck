import { assertEquals } from "@std/assert";
import { pruneOldChunks } from "../../worker/modules/releases/chunks.ts";

Deno.test("pruneOldChunks deletes chunks older than a day, on every page", async () => {
  const now = Date.parse("2026-12-26T12:00:00Z");
  const object = (key: string, uploaded: string) => ({ key, uploaded: new Date(uploaded) });
  const pages = [
    { objects: [object("chunks/1/old", "2026-12-25T11:00:00Z")], truncated: true, cursor: "next" },
    {
      objects: [
        object("chunks/1/new", "2026-12-26T11:00:00Z"),
        object("chunks/2/old", "2026-12-01T11:00:00Z"),
      ],
      truncated: false,
    },
  ];
  const deleted: string[] = [];
  const bucket = {
    list: (options: { prefix: string; cursor?: string }) => {
      assertEquals(options.prefix, "chunks/");
      return Promise.resolve(pages[options.cursor ? 1 : 0]);
    },
    delete: (keys: string[]) => Promise.resolve(void deleted.push(...keys)),
  } as unknown as R2Bucket;
  await pruneOldChunks(bucket, now);
  assertEquals(deleted, ["chunks/1/old", "chunks/2/old"]);
});
