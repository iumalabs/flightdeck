import { expect, test } from "@playwright/test";
import type { APIRequestContext } from "@playwright/test";
import { mintTestSession } from "../e2e/support/session.ts";
import { getDsnKey } from "./support/dsn-key.ts";

// issue #193 — secrets are gone from everything the dashboard can read back.
async function headers() {
  const identity = { sub: "contract-scrub", email: "scrub@test.dev", role: "member" };
  return { Cookie: `fd_session=${await mintTestSession(identity)}` };
}

async function send(request: APIRequestContext, type: string, payload: object, extra = {}) {
  const json = JSON.stringify(payload);
  const length = new TextEncoder().encode(json).length;
  const res = await request.post(`/api/1/envelope/?sentry_key=${await getDsnKey()}`, {
    data: [
      JSON.stringify({ event_id: crypto.randomUUID() }),
      JSON.stringify({ type, length, ...extra }),
      json,
    ].join("\n"),
  });
  expect(res.status()).toBe(200);
}

test("a stored event no longer contains the secrets it was sent with", async ({ request }) => {
  const marker = `scrub-${crypto.randomUUID().slice(0, 8)}`;
  await send(request, "event", {
    event_id: crypto.randomUUID(),
    user: { id: marker, email: "user@example.com" },
    exception: {
      values: [{
        type: marker,
        value: "GET /pay?token=leaked-in-title failed",
        stacktrace: {
          frames: [{ filename: "pay.js", in_app: true, vars: { password: "leaked-in-vars" } }],
        },
      }],
    },
    breadcrumbs: [{ category: "fetch", message: "ok", data: { api_key: "leaked-in-crumb" } }],
  });

  const list = await request.get("/api/internal/v1/issues?project=1", { headers: await headers() });
  const { issues } = await list.json() as { issues: { id: string; title: string }[] };
  const issue = issues.find((candidate) => candidate.title.includes(marker));
  expect(issue?.title).toContain("token=[Filtered] failed");

  const res = await request.get(`/api/internal/v1/issues/${issue!.id}?project=1`, {
    headers: await headers(),
  });
  const detail = await res.text();
  expect(detail).not.toContain("leaked-in");
  expect(detail).toContain("[Filtered]");
  expect(detail).toContain("user@example.com");
});

test("a stored log line no longer contains the secrets it was sent with", async ({ request }) => {
  const marker = `scrublog${crypto.randomUUID().slice(0, 8)}`;
  await send(request, "log", {
    items: [{
      timestamp: Date.now() / 1000,
      level: "info",
      body: `${marker} password=leaked-in-body`,
      attributes: { api_key: { value: "leaked-in-attribute", type: "string" } },
    }],
  }, { item_count: 1, content_type: "application/vnd.sentry.items.log+json" });

  const search = async () => {
    const res = await request.get(`/api/internal/v1/logs/search?project=1&q=${marker}`, {
      headers: await headers(),
    });
    return await res.text();
  };
  await expect.poll(search, { timeout: 20_000 }).toContain(`${marker} password=[Filtered]`);
  expect(await search()).not.toContain("leaked-in");
});
