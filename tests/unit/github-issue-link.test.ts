import { assertEquals, assertStringIncludes } from "@std/assert";
import { generateKeyPairSync } from "node:crypto";
import {
  createGithubIssue,
  loadGithubLink,
  parseNewGithubIssue,
} from "../../worker/modules/github/issue-link.ts";
import { open, seed } from "./support/issues-db.ts";

const { privateKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  publicKeyEncoding: { type: "spki", format: "pem" },
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
});
const TEXT = { repository: "o/r", title: "Boom", body: "It broke" };

function setUp() {
  const { sqlite, db } = open();
  seed(sqlite, { id: "a" });
  sqlite.exec(
    `INSERT INTO repository_connections (project_id, owner, repo, installation_id)
     VALUES (50, 'o', 'r', '42')`,
  );
  const env = { DB: db, GITHUB_APP_ID: "1", GITHUB_APP_PRIVATE_KEY: privateKey };
  return {
    sqlite,
    db,
    create: (text = TEXT) => createGithubIssue(env, "50", "a", "me", text),
    count: (table: string) => sqlite.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get()!.n,
  };
}

type Answer = Response | Error;

async function withGithub<T>(answers: Answer[], run: () => Promise<T>) {
  const realFetch = globalThis.fetch;
  const requests: { url: string; auth: string | null; body: unknown }[] = [];
  globalThis.fetch = ((url: string, init: RequestInit) => {
    const answer = answers[requests.length];
    requests.push({
      url,
      auth: new Headers(init.headers).get("Authorization"),
      body: JSON.parse(String(init.body)),
    });
    return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer);
  }) as typeof fetch;
  try {
    return { result: await run(), requests };
  } finally {
    globalThis.fetch = realFetch;
  }
}

const token = () => Response.json({ token: "ghs_x" }, { status: 201 });
const created = () => Response.json({ number: 12 }, { status: 201 });

Deno.test("a GitHub issue is created with a token for that alone, and its number is kept", async () => {
  const { sqlite, db, create } = setUp();
  assertEquals(await loadGithubLink(db, "50", "a"), { githubIssue: null, githubRepository: "o/r" });

  const { result, requests } = await withGithub([token(), created()], create);
  const link = { number: 12, url: "https://github.com/o/r/issues/12" };
  assertEquals(result, { ok: true, ...link });
  assertEquals(requests[0].url, "https://api.github.com/app/installations/42/access_tokens");
  assertEquals(requests[0].body, { repositories: ["r"], permissions: { issues: "write" } });
  assertEquals(requests[1], {
    url: "https://api.github.com/repos/o/r/issues",
    auth: "Bearer ghs_x",
    body: { title: "Boom", body: "It broke" },
  });
  assertEquals((await loadGithubLink(db, "50", "a")).githubIssue, link);
  const entry = sqlite.prepare("SELECT actor_sub, action, after_json FROM audit_log").get()!;
  assertEquals([entry.actor_sub, entry.action], ["me", "github.create_issue"]);
  assertEquals(JSON.parse(String(entry.after_json)), {
    issueId: "a",
    repository: "o/r",
    number: 12,
  });

  // The link stays when the project moves on to another repository.
  sqlite.exec("UPDATE repository_connections SET repo = 'other'");
  assertEquals((await loadGithubLink(db, "50", "a")).githubIssue, link);
});

Deno.test("two people at once create one GitHub issue", async () => {
  const { create, count } = setUp();
  const { result, requests } = await withGithub(
    [token(), created()],
    () => Promise.all([create(), create()]),
  );
  assertEquals(result.map((one) => one.ok).sort(), [false, true]);
  assertEquals(requests.length, 2);
  assertEquals(count("github_issues"), 1);

  const again = await withGithub([], create);
  assertEquals(again.result.ok === false && again.result.status, 409);
  assertEquals(again.requests, []);
});

Deno.test("an attempt that was cut off blocks others for two minutes only", async () => {
  const { sqlite, create } = setUp();
  sqlite.exec("INSERT INTO github_issues (issue_id, owner, repo) VALUES ('a', 'o', 'r')");
  assertEquals((await withGithub([], create)).requests, []);
  sqlite.exec("UPDATE github_issues SET created_at = datetime('now', '-3 minutes')");
  assertEquals((await withGithub([token(), created()], create)).result.ok, true);
});

Deno.test("a refusal by GitHub is explained, and can be tried again", async () => {
  const status = (code: number) => new Response("{}", { status: code });
  const cases: [Answer[], string][] = [
    [[status(422)], "may not create issues in o/r"],
    [[status(404)], "not installed for o/r any more"],
    [[status(403)], "not installed for o/r any more"],
    [[status(401)], "did not accept FlightDeck's GitHub App (401)"],
    [[new Error("offline")], "Nothing was created"],
    [[token(), status(403)], "may not create issues in o/r"],
    [[token(), status(410)], "Issues are turned off in o/r"],
    [[token(), status(500)], "did not create the issue (500)"],
    [[token(), new Error("timeout")], "the issue may exist"],
    [[token(), new Response("<html>", { status: 201 })], "the issue may exist"],
    [[token(), Response.json({ number: "1/../2" }, { status: 201 })], "the issue may exist"],
  ];
  const { create, count } = setUp();
  for (const [answers, message] of cases) {
    const { result } = await withGithub(answers, create);
    assertEquals(result.ok, false);
    if (!result.ok) {
      assertStringIncludes(result.message, message);
      assertEquals(result.status, 502);
    }
    assertEquals([count("github_issues"), count("audit_log")], [0, 0], message);
  }
  assertEquals((await withGithub([token(), created()], create)).result.ok, true);
});

Deno.test("the text only goes to the repository that the person was shown", async () => {
  const { sqlite, create } = setUp();
  const attempt = async () => {
    const { result, requests } = await withGithub([], create);
    assertEquals(requests, []);
    return result.ok || result.status;
  };
  sqlite.exec("UPDATE repository_connections SET repo = 'public'");
  assertEquals(await attempt(), 409);
  sqlite.exec("UPDATE repository_connections SET repo = 'r', installation_id = NULL");
  assertEquals(await attempt(), 404);
});

Deno.test("only a complete text of a reasonable length is accepted", () => {
  assertEquals(parseNewGithubIssue({ ...TEXT, title: " Boom " }), TEXT);
  assertEquals(parseNewGithubIssue({ ...TEXT, body: "" })?.body, "");
  for (
    const wrong of [
      null,
      "text",
      { ...TEXT, repository: undefined },
      { ...TEXT, title: "  " },
      { ...TEXT, title: "x".repeat(257) },
      { ...TEXT, body: 1 },
      { ...TEXT, body: "x".repeat(20_001) },
    ]
  ) {
    assertEquals(parseNewGithubIssue(wrong), null);
  }
});
