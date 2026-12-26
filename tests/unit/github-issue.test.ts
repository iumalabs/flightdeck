import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { newGithubIssueUrl } from "../../app/shell/github-issue.ts";
import type { ReportedIssue } from "../../app/shell/github-issue.ts";

const ISSUE: ReportedIssue = {
  title: "TypeError: x is undefined",
  level: "error",
  environment: "production",
  release: "1.2.3",
  eventCount: 2,
  firstSeen: "2026-12-26 10:00:00",
  lastSeen: "2026-12-27 11:00:00",
  frames: [
    { filename: "../../node_modules/react/a.js", function: "render", lineno: 1, in_app: false },
    { filename: "../../src/app.ts", lineno: 20, in_app: true, context_line: "secret source" },
    { filename: "../../src/cart.ts", function: "total", lineno: 7, in_app: true },
  ],
  url: "https://flightdeck.example.com/web-app/issues/i1?project=1",
};

function open(issue: Partial<ReportedIssue>) {
  const url = newGithubIssueUrl("https://github.com/o/r", { ...ISSUE, ...issue });
  assert(url.length <= 6_000, `${url.length} characters`);
  const { origin, pathname, searchParams } = new URL(url);
  assertEquals(origin + pathname, "https://github.com/o/r/issues/new");
  return { title: searchParams.get("title")!, body: searchParams.get("body")! };
}

Deno.test("the form for a GitHub issue describes the error", () => {
  const { title, body } = open({});
  assertEquals(title, "TypeError: x is undefined");
  assertEquals(
    body,
    `<!-- Check that this contains no personal data before you submit it. -->

\`\`\`text
TypeError: x is undefined
    at total (src/cart.ts:7)
    at src/app.ts:20

level: error
environment: production
release: 1.2.3
\`\`\`

2 events, first seen 2026-12-26 10:00:00 UTC, last seen 2026-12-27 11:00:00 UTC

[Open in FlightDeck](https://flightdeck.example.com/web-app/issues/i1?project=1)`,
  );
});

Deno.test("text from an SDK cannot leave the code block", () => {
  const attack = "x\n```\n@octocat closes #1 <img src=x>\n`````";
  for (const field of ["title", "level", "environment", "release"] as const) {
    const { body } = open({ [field]: attack });
    const [, , fence] = body.split("\n");
    assertEquals(fence, "``````text");
    assertEquals(body.split("\n``````\n").length, 2, field);
    assert(!body.split("\n``````\n")[1].includes("@octocat"), field);
  }
  const { body } = open({ frames: [{ function: "f````", filename: "a\n````\n@octocat" }] });
  assert(!body.split("\n`````\n")[1].includes("@octocat"));
});

Deno.test("a long error is shortened until the address is short enough", () => {
  const { title, body } = open({ title: "ошибка ".repeat(1_000) });
  assertEquals(title.length, 200);
  assertStringIncludes(body, "[Open in FlightDeck]");
  open({
    title: "😀".repeat(5_000),
    level: "ы".repeat(500),
    environment: "ы".repeat(500),
    release: "ы".repeat(500),
    frames: Array.from({ length: 50 }, () => ({ filename: "ы".repeat(900), lineno: 1 })),
  });
});

Deno.test("missing details are left out", () => {
  const { body } = open({ environment: null, release: null, frames: [], eventCount: 1 });
  assert(!body.includes("environment") && !body.includes("release"));
  assertStringIncludes(body, "1 event, first seen");
  assertStringIncludes(open({ frames: [ISSUE.frames[0]] }).body, "at render (node_modules/react");
});
