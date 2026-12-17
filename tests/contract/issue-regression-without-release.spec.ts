import { expect, test } from "@playwright/test";
import type { APIRequestContext } from "@playwright/test";
import { getDsnKey } from "./support/dsn-key.ts";
import { CONTRACT_TEST_ACTOR, ensureContractTestActor } from "./support/seed-actor.ts";
import { mintTestSession } from "../e2e/support/session.ts";

const PROJECT_ID = "1";

async function sendError(request: APIRequestContext, title: string, release?: string) {
  const eventId = crypto.randomUUID();
  const payload = JSON.stringify({
    event_id: eventId,
    level: "error",
    release,
    exception: { values: [{ type: title, value: "seeded" }] },
  });
  const length = new TextEncoder().encode(payload).length;
  const res = await request.post(
    `/api/${PROJECT_ID}/envelope?sentry_key=${await getDsnKey()}&sentry_version=7`,
    {
      data: [
        JSON.stringify({ event_id: eventId }),
        JSON.stringify({ type: "event", length }),
        payload,
      ].join("\n"),
    },
  );
  expect(res.status()).toBe(200);
}

async function setup(request: APIRequestContext, release?: string) {
  await ensureContractTestActor();
  const session = await mintTestSession({ ...CONTRACT_TEST_ACTOR, role: "member" });
  const headers = { Cookie: `fd_session=${session}` };
  const title = `norelease-${crypto.randomUUID()}`;
  await sendError(request, title, release);
  const find = async () => {
    const res = await request.get(`/api/internal/v1/issues?status=all&project=${PROJECT_ID}`, {
      headers,
    });
    const { issues } = await res.json();
    return issues.find((issue: { title: string }) => issue.title.startsWith(title));
  };
  const resolve = async (mode: string) => {
    const { id } = await find();
    const res = await request.post(`/api/internal/v1/issues/${id}/resolve`, {
      headers,
      data: { mode },
    });
    expect(res.status()).toBe(200);
    expect(await find()).toMatchObject({ status: "resolved", regressed: false });
  };
  return { title, find, resolve };
}

// issue #167 — without a release the issue used to stay resolved however often the error came back.
test("an issue resolved without a release reopens as regressed on its next occurrence", async ({ request }) => {
  const { title, find, resolve } = await setup(request);
  await resolve("exact");
  await sendError(request, title);
  expect(await find()).toMatchObject({ status: "unresolved", regressed: true, eventCount: 2 });
});

test("an issue resolved in a release reopens when an occurrence reports no release", async ({ request }) => {
  const { title, find, resolve } = await setup(request, `r-${crypto.randomUUID()}`);
  await resolve("exact");
  await sendError(request, title);
  expect(await find()).toMatchObject({ status: "unresolved", regressed: true });
});

test("a release that was already known does not reopen the issue", async ({ request }) => {
  const release = `r-${crypto.randomUUID()}`;
  const { title, find, resolve } = await setup(request, release);
  await resolve("exact");
  await sendError(request, title, release);
  expect(await find()).toMatchObject({ status: "resolved" });

  await resolve("next-release");
  await sendError(request, title);
  expect(await find()).toMatchObject({ status: "resolved" });
});
