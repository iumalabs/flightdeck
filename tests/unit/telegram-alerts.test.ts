import { assertEquals, assertStringIncludes } from "@std/assert";
import { DatabaseSync } from "node:sqlite";
import { MAX_ISSUE_ALERTS_PER_WINDOW, notifyIssue } from "../../worker/modules/alerts/notify.ts";
import { safeNextPath } from "../../worker/auth/next-path.ts";

const TOKEN = "123:very-secret";

// Real SQLite: the cap lives in the UPDATE statement itself.
function makeEnv(respond: (params: { chat_id: string; text: string }) => Response) {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec("CREATE TABLE projects (id INTEGER PRIMARY KEY, name TEXT)");
  sqlite.exec(
    Deno.readTextFileSync(
      new URL("../../worker/db/migrations/0010_telegram_alerts.sql", import.meta.url),
    ),
  );
  sqlite.exec("INSERT INTO projects VALUES (1, 'shop')");
  sqlite.exec("INSERT INTO telegram_chats (project_id, chat_id, title) VALUES (1, '-5', 'Ops')");
  const prepare = (sql: string) => ({
    bind: (...args: (string | number)[]) => ({
      first: () => Promise.resolve(sqlite.prepare(sql).get(...args) ?? null),
      run: () => Promise.resolve(sqlite.prepare(sql).run(...args)),
    }),
  });
  const sent: { chat_id: string; text: string }[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (_input, init) => {
    const params = JSON.parse(String(init?.body));
    sent.push(params);
    return Promise.resolve(respond(params));
  };
  return {
    env: { DB: { prepare } as unknown as D1Database, TELEGRAM_BOT_TOKEN: TOKEN },
    sqlite,
    sent,
    restore: () => {
      globalThis.fetch = realFetch;
      sqlite.close();
    },
  };
}

const ALERT = { kind: "new", issueId: "i1", title: "Boom", culprit: null, level: "error" } as const;

Deno.test("issue alerts pause after the cap with one notice, and resume in the next window", async () => {
  const t = makeEnv(() => Response.json({ ok: true, result: {} }));
  try {
    for (let i = 0; i < MAX_ISSUE_ALERTS_PER_WINDOW + 5; i++) await notifyIssue(t.env, "1", ALERT);
    assertEquals(t.sent.length, MAX_ISSUE_ALERTS_PER_WINDOW + 1);
    assertStringIncludes(t.sent.at(-1)!.text, "paused");

    t.sqlite.exec("UPDATE telegram_chats SET window_started_at = datetime('now', '-11 minutes')");
    await notifyIssue(t.env, "1", ALERT);
    assertStringIncludes(t.sent.at(-1)!.text, "New issue in shop");
  } finally {
    t.restore();
  }
});

Deno.test("a group that became a supergroup keeps receiving alerts", async () => {
  const t = makeEnv(({ chat_id }) =>
    chat_id === "-5"
      ? Response.json({ ok: false, parameters: { migrate_to_chat_id: -100777 } }, { status: 400 })
      : Response.json({ ok: true, result: {} })
  );
  try {
    await notifyIssue(t.env, "1", ALERT);
    assertEquals(t.sent.map((m) => m.chat_id), ["-5", "-100777"]);
    assertEquals(t.sqlite.prepare("SELECT chat_id FROM telegram_chats").get()?.chat_id, "-100777");
  } finally {
    t.restore();
  }
});

Deno.test("a failed delivery neither throws nor logs the bot token", async () => {
  const t = makeEnv(() => {
    throw new TypeError(`error sending request for url (https://api.telegram.org/bot${TOKEN}/x)`);
  });
  const logged: string[] = [];
  const realError = console.error;
  console.error = (...args) => logged.push(args.map(String).join(" "));
  try {
    await notifyIssue(t.env, "1", ALERT);
    assertEquals(logged.length, 1);
    assertEquals(logged[0].includes(TOKEN), false);
  } finally {
    console.error = realError;
    t.restore();
  }
});

Deno.test("sign-in returns only to app pages on this origin", () => {
  assertEquals(safeNextPath("/web-app/issues/a?project=8"), "/web-app/issues/a?project=8");
  for (
    const bad of [
      undefined,
      "",
      "/docs",
      "//evil.example/web-app/",
      "https://evil.example/web-app/",
      "/\\evil.example/web-app/",
      "/web-app/../logout",
      "javascript:alert(1)",
    ]
  ) assertEquals(safeNextPath(bad), "/web-app/");
});

Deno.test("an alert says that its release is a commit", async () => {
  const t = makeEnv(() => Response.json({ ok: true, result: {} }));
  try {
    await notifyIssue(t.env, "1", { ...ALERT, release: "75363e8" });
    assertStringIncludes(t.sent[0].text, "commit 75363e8");
  } finally {
    t.restore();
  }
});
