import { expect, test } from "@playwright/test";
import { getDsnKey } from "./support/dsn-key.ts";
import { CONTRACT_TEST_ACTOR, ensureContractTestActor } from "./support/seed-actor.ts";
import { mintTestSession } from "../e2e/support/session.ts";

const PROJECT_ID = "1";

function envelope(eventId: string, title: string): string {
  const payload = JSON.stringify({
    event_id: eventId,
    level: "error",
    exception: { values: [{ type: title, value: "seeded" }] },
  });
  const length = new TextEncoder().encode(payload).length;
  return [
    JSON.stringify({ event_id: eventId }),
    JSON.stringify({ type: "event", length }),
    payload,
  ].join("\n");
}

test("an issue reports its daily trend and can be reopened after being resolved", async ({ request }) => {
  await ensureContractTestActor();
  const headers = {
    Cookie: `fd_session=${await mintTestSession({ ...CONTRACT_TEST_ACTOR, role: "member" })}`,
  };
  const title = `trend-${crypto.randomUUID()}`;
  const dsnKey = await getDsnKey();
  for (let i = 0; i < 2; i++) {
    const res = await request.post(
      `/api/${PROJECT_ID}/envelope?sentry_key=${dsnKey}&sentry_version=7`,
      { data: envelope(crypto.randomUUID(), title) },
    );
    expect(res.status()).toBe(200);
  }

  const findIssue = async (query = "") => {
    const res = await request.get(`/api/internal/v1/issues?project=${PROJECT_ID}${query}`, {
      headers,
    });
    const { issues } = await res.json();
    return issues.find((issue: { title: string }) => issue.title.startsWith(title));
  };
  await expect.poll(async () => (await findIssue())?.eventCount).toBe(2);
  const issue = await findIssue();
  expect(issue.trend).toHaveLength(14);
  expect(issue.trend.at(-1).count).toBe(2);

  const url = `/api/internal/v1/issues/${issue.id}`;
  const detail = await (await request.get(`${url}?project=${PROJECT_ID}`, { headers })).json();
  expect(detail.trend).toEqual(issue.trend);

  expect((await request.post(`${url}/resolve`, { headers, data: { mode: "exact" } })).status())
    .toBe(200);
  expect(await findIssue()).toBeUndefined();

  expect((await request.post(`${url}/unresolve`, { headers })).status()).toBe(200);
  expect(await findIssue()).toMatchObject({ status: "unresolved", regressed: false });
});

test("reopening needs a session and an existing issue", async ({ request }) => {
  const path = "/api/internal/v1/issues/does-not-exist/unresolve";
  expect((await request.post(path)).status()).toBe(403);
  const headers = {
    Cookie: `fd_session=${await mintTestSession({ ...CONTRACT_TEST_ACTOR, role: "member" })}`,
  };
  expect((await request.post(path, { headers })).status()).toBe(404);
});
