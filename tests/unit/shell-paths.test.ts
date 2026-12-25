import { assertEquals } from "@std/assert";
import { eventPath, parsePathname, pathFor, SCREENS } from "../../app/shell/paths.ts";

Deno.test("every screen's path parses back to that screen", () => {
  for (const screen of SCREENS) {
    assertEquals(parsePathname(pathFor(screen)), { screen, detailId: null, eventId: null });
  }
});

Deno.test("item ids round-trip, including characters that need encoding", () => {
  const id = "app@1.2.3/beta 4%";
  assertEquals(parsePathname(pathFor("releases", id)), {
    screen: "releases",
    detailId: id,
    eventId: null,
  });
});

Deno.test("unknown, root and malformed paths do not throw", () => {
  for (const path of ["/", "/web-app", "/web-app/", "/web-app/nope", "/web-app/constructor"]) {
    assertEquals(parsePathname(path), { screen: "overview", detailId: null, eventId: null });
  }
  assertEquals(parsePathname("/web-app/issues/%E0%A4%A"), {
    screen: "issues",
    detailId: "%E0%A4%A",
    eventId: null,
  });
});

Deno.test("an event of an issue has its own path, and other screens have no events", () => {
  assertEquals(parsePathname(eventPath("a/b", "e 1")), {
    screen: "issues",
    detailId: "a/b",
    eventId: "e 1",
  });
  for (
    const path of ["issues/a/events", "issues/a/events/", "issues/a/other/e", "releases/a/events/e"]
  ) {
    assertEquals(parsePathname(`/web-app/${path}`).eventId, null, path);
  }
});
