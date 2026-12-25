import { expect, test } from "@playwright/test";
import { getDsnKey } from "./support/dsn-key.ts";
import { CONTRACT_TEST_ACTOR, ensureContractTestActor } from "./support/seed-actor.ts";
import { mintTestSession } from "../e2e/support/session.ts";

const API = "/api/internal/v1/issues";

function envelope(title: string): string {
  const id = crypto.randomUUID();
  const payload = JSON.stringify({
    event_id: id,
    level: "error",
    exception: { values: [{ type: title, value: "seeded" }] },
  });
  const length = new TextEncoder().encode(payload).length;
  return [JSON.stringify({ event_id: id }), JSON.stringify({ type: "event", length }), payload]
    .join("\n");
}

test("several issues are ignored together, stay ignored on new events, and can be reopened", async ({ request }) => {
  await ensureContractTestActor();
  const headers = {
    Cookie: `fd_session=${await mintTestSession({ ...CONTRACT_TEST_ACTOR, role: "member" })}`,
  };
  const dsnKey = await getDsnKey();
  const send = async (title: string) => {
    const res = await request.post(`/api/1/envelope?sentry_key=${dsnKey}&sentry_version=7`, {
      data: envelope(title),
    });
    expect(res.status()).toBe(200);
  };
  const mark = `status-${crypto.randomUUID()}`;
  await send(`${mark}-one`);
  await send(`${mark}-two`);

  const list = async (status: string) =>
    await (await request.get(`${API}?project=1&q=${mark}&status=${status}`, { headers })).json();
  const open = await list("unresolved");
  expect(open.total).toBe(2);
  const ids = open.issues.map((issue: { id: string }) => issue.id);
  const change = (status: string) =>
    request.post(`${API}/status?project=1`, { headers, data: { ids, status } });

  const before = await (await request.get(`${API}/summary?project=1`, { headers })).json();
  expect(await (await change("ignored")).json()).toEqual({ status: "ignored", changed: 2 });
  const after = await (await request.get(`${API}/summary?project=1`, { headers })).json();
  expect(before.unresolved - after.unresolved).toBe(2);
  expect(after.total).toBe(before.total);

  await send(`${mark}-one`);
  expect((await list("unresolved")).total).toBe(0);
  const ignored = await list("ignored");
  expect(ignored.issues.map((issue: { eventCount: number }) => issue.eventCount).sort())
    .toEqual([1, 2]);

  expect((await (await change("unresolved")).json()).changed).toBe(2);
  expect((await list("unresolved")).total).toBe(2);
});

test("changing statuses needs a session, a valid body, and the project's own issues", async ({ request }) => {
  const path = `${API}/status?project=1`;
  const data = { ids: ["does-not-exist"], status: "ignored" };
  expect((await request.post(path, { data })).status()).toBe(403);
  await ensureContractTestActor();
  const headers = {
    Cookie: `fd_session=${await mintTestSession({ ...CONTRACT_TEST_ACTOR, role: "member" })}`,
  };
  expect(await (await request.post(path, { headers, data })).json()).toMatchObject({ changed: 0 });
  for (const bad of [{ ids: [], status: "ignored" }, { ids: ["a"], status: "deleted" }]) {
    expect((await request.post(path, { headers, data: bad })).status()).toBe(400);
  }
});
