import { assertEquals } from "@std/assert";
import { listIssues, parseFilter, summarizeIssues } from "../../worker/modules/issues/list.ts";
import { changeStatus, parseStatusChange } from "../../worker/modules/issues/status.ts";
import { open, seed } from "./support/issues-db.ts";

const NOW = new Date("2026-06-15T12:00:00Z");

const filter = (query: Record<string, string> = {}) => parseFilter((name) => query[name]);
const ids = (page: { issues: { id: string }[] }) => page.issues.map((issue) => issue.id);

Deno.test("list parameters fall back to defaults and are bounded", () => {
  const defaults = { status: "unresolved", search: "", environment: "", sort: "recent", limit: 50 };
  assertEquals(filter(), defaults as ReturnType<typeof filter>);
  assertEquals(
    filter({ status: "nope", sort: "constructor", limit: "-1" }),
    defaults as ReturnType<typeof filter>,
  );
  assertEquals(filter({ limit: "100000" }).limit, 500);
  assertEquals(filter({ limit: "1.5" }).limit, 50);
  assertEquals(filter({ q: `  ${"x".repeat(900)}` }).search.length, 200);
});

Deno.test("issues are filtered by project and status, sorted, and cut to the limit with a full total", async () => {
  const { sqlite, db } = open();
  seed(sqlite, { id: "a", count: 5, first: "2026-06-03 00:00:00", last: "2026-06-10 00:00:00" });
  seed(sqlite, { id: "b", count: 9, first: "2026-06-01 00:00:00", last: "2026-06-12 00:00:00" });
  seed(sqlite, { id: "c", count: 7, first: "2026-06-05 00:00:00", last: "2026-06-11 00:00:00" });
  seed(sqlite, { id: "done", status: "resolved" });
  seed(sqlite, { id: "quiet", status: "ignored" });
  seed(sqlite, { id: "foreign", project: 51 });

  const list = (query: Record<string, string>) => listIssues(db, "50", filter(query), NOW);
  assertEquals(ids(await list({})), ["b", "c", "a"]);
  assertEquals(ids(await list({ sort: "events" })), ["b", "c", "a"]);
  assertEquals(ids(await list({ sort: "new" })), ["c", "a", "b"]);
  assertEquals(ids(await list({ status: "resolved" })), ["done"]);
  assertEquals(ids(await list({ status: "ignored" })), ["quiet"]);
  assertEquals((await list({ status: "all" })).total, 5);
  const page = await list({ limit: "2" });
  assertEquals([ids(page), page.total], [["b", "c"], 3]);
});

Deno.test("search matches title and location, ignores case, and takes special characters literally", async () => {
  const { sqlite, db } = open();
  seed(sqlite, { id: "a", title: "TypeError: x is 100% broken" });
  seed(sqlite, { id: "b", title: "Boom", culprit: "src/Checkout_Form.ts" });
  seed(sqlite, { id: "c", title: "Ошибка оплаты" });

  const search = async (q: string) => ids(await listIssues(db, "50", filter({ q }), NOW));
  assertEquals(await search("typeerror"), ["a"]);
  assertEquals(await search("checkout_form"), ["b"]);
  assertEquals(await search("%"), ["a"]);
  assertEquals(await search("Ошибка"), ["c"]);
  assertEquals(await search("' OR 1=1 --"), []);
  assertEquals(await search("x".repeat(150)), []);
});

Deno.test("the environment is that of the latest event, and the choices do not depend on the search", async () => {
  const { sqlite, db } = open();
  seed(sqlite, {
    id: "moved",
    events: [
      { at: "2026-06-10 00:00:00", environment: "staging" },
      { at: "2026-06-14 00:00:00", environment: "production" },
    ],
  });
  seed(sqlite, { id: "dev", events: [{ at: "2026-06-14 00:00:00", environment: "dev" }] });
  seed(sqlite, { id: "none" });

  const list = (query: Record<string, string>) => listIssues(db, "50", filter(query), NOW);
  assertEquals(ids(await list({ environment: "production" })), ["moved"]);
  assertEquals(ids(await list({ environment: "staging" })), []);
  assertEquals((await list({ q: "nothing" })).environments, ["dev", "production"]);

  const moved = (await list({ q: "moved" })).issues[0];
  assertEquals(moved.trend.length, 14);
  assertEquals(moved.trend.filter((day) => day.count > 0), [
    { date: "2026-06-10", count: 1 },
    { date: "2026-06-14", count: 1 },
  ]);
});

Deno.test("the summary counts issues and events of one project", async () => {
  const { sqlite, db } = open();
  seed(sqlite, { id: "new", first: "2026-06-14 13:00:00" });
  seed(sqlite, { id: "old", first: "2026-06-14 11:00:00" });
  seed(sqlite, { id: "back", mode: "exact" });
  seed(sqlite, {
    id: "quiet",
    status: "ignored",
    first: "2026-06-15 11:00:00",
    events: [{ at: "2026-06-15 11:00:00" }],
  });
  seed(sqlite, { id: "foreign", project: 51, events: [{ at: "2026-06-15 11:00:00" }] });

  const { trend, ...counts } = await summarizeIssues(db, "50", NOW);
  assertEquals(counts, { total: 4, unresolved: 3, regressed: 1, fresh: 1 });
  assertEquals(trend.at(-1), { date: "2026-06-15", count: 1 });

  sqlite.exec("DELETE FROM events; DELETE FROM issues");
  assertEquals((await summarizeIssues(db, "50", NOW)).total, 0);
});

Deno.test("a status change is limited to known statuses and 100 issues", () => {
  assertEquals(parseStatusChange({ ids: ["a", "a", "b"], status: "ignored" }), {
    ids: ["a", "b"],
    status: "ignored",
  });
  const many = Array.from({ length: 101 }, (_, i) => String(i));
  for (
    const bad of [
      null,
      {},
      { ids: [], status: "ignored" },
      { ids: ["a"], status: "deleted" },
      {
        ids: [1],
        status: "ignored",
      },
      { ids: "a", status: "ignored" },
      { ids: many, status: "ignored" },
    ]
  ) assertEquals(parseStatusChange(bad), null);
});

Deno.test("changing several issues records each one and skips foreign and unchanged issues", async () => {
  const { sqlite, db } = open();
  seed(sqlite, { id: "a", events: [{ at: "2026-06-14 00:00:00", release: "1.0" }] });
  seed(sqlite, { id: "b", events: [{ at: "2026-06-14 00:00:00", release: "1.0" }] });
  seed(sqlite, { id: "c" });
  seed(sqlite, { id: "done", status: "resolved", mode: "next-release" });
  seed(sqlite, { id: "foreign", project: 51 });
  const all = ["a", "b", "c", "done", "foreign", "missing"];

  assertEquals(await changeStatus(db, "50", "me", { ids: all, status: "resolved" }), 3);
  const rows = () =>
    sqlite.prepare(
      `SELECT issues.id, status, resolved_mode AS mode, version FROM issues
       LEFT JOIN releases ON releases.id = resolved_release_id ORDER BY issues.id`,
    ).all().map((row) => ({ ...row }));
  assertEquals(rows(), [
    { id: "a", status: "resolved", mode: "exact", version: "1.0" },
    { id: "b", status: "resolved", mode: "exact", version: "1.0" },
    { id: "c", status: "resolved", mode: "exact", version: null },
    { id: "done", status: "resolved", mode: "next-release", version: null },
    { id: "foreign", status: "unresolved", mode: null, version: null },
  ]);
  const audit = () =>
    sqlite.prepare("SELECT action, after_json FROM audit_log ORDER BY rowid").all()
      .map((row) => [row.action, JSON.parse(row.after_json as string).issueId]);
  assertEquals(audit(), [["issue.resolve", "a"], ["issue.resolve", "b"], ["issue.resolve", "c"]]);

  assertEquals(await changeStatus(db, "50", "me", { ids: ["a"], status: "ignored" }), 1);
  assertEquals(await changeStatus(db, "50", "me", { ids: ["a"], status: "ignored" }), 0);
  assertEquals(rows()[0], { id: "a", status: "ignored", mode: null, version: null });
  assertEquals(await changeStatus(db, "50", "me", { ids: ["a"], status: "unresolved" }), 1);
  assertEquals(audit().slice(3), [["issue.ignore", "a"], ["issue.unresolve", "a"]]);
  // Reopened by hand, so not shown as an issue that came back.
  assertEquals((await listIssues(db, "50", filter({ q: "a" }), NOW)).issues[0].regressed, false);
});
