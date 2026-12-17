import { assertEquals } from "@std/assert";
import { parsePathname, pathFor, SCREENS } from "../../app/shell/paths.ts";

Deno.test("every screen's path parses back to that screen", () => {
  for (const screen of SCREENS) {
    assertEquals(parsePathname(pathFor(screen)), { screen, detailId: null });
  }
});

Deno.test("item ids round-trip, including characters that need encoding", () => {
  const id = "app@1.2.3/beta 4%";
  assertEquals(parsePathname(pathFor("releases", id)), { screen: "releases", detailId: id });
});

Deno.test("unknown, root and malformed paths do not throw", () => {
  for (const path of ["/", "/web-app", "/web-app/", "/web-app/nope", "/web-app/constructor"]) {
    assertEquals(parsePathname(path), { screen: "overview", detailId: null });
  }
  assertEquals(parsePathname("/web-app/issues/%E0%A4%A"), {
    screen: "issues",
    detailId: "%E0%A4%A",
  });
});
