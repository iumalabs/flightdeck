import { assertEquals } from "@std/assert";
import { commitHash, releaseLabel } from "../../worker/modules/releases/commit-name.ts";

Deno.test("only a release that is nothing but a commit hash is recognized as one", () => {
  const full = "75363e8c1f0a9b2d3e4f5a6b7c8d9e0f1a2b3c4d";
  assertEquals(commitHash("75363e8"), "75363e8");
  assertEquals(commitHash(full.toUpperCase()), full);
  for (
    const version of [
      "1.23.1",
      "v1.31.1",
      "20261226",
      "1234567",
      "75363e",
      `${full}0`,
      "web@75363e8",
      "75363e8-dirty",
      "",
    ]
  ) assertEquals(commitHash(version), null, version);
});

Deno.test("messages name the kind of release", () => {
  assertEquals(releaseLabel("75363E8C1F0A"), "commit 75363e8");
  assertEquals(releaseLabel("1.23.1"), "1.23.1");
});
