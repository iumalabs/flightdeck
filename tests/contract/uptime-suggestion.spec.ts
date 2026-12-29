import { expect, test } from "@playwright/test";
import type { APIRequestContext } from "@playwright/test";
import { mintTestSession } from "../e2e/support/session.ts";
import { CONTRACT_TEST_ACTOR, ensureContractTestActor } from "./support/seed-actor.ts";

// issue #261: a project without checks gets an address suggested from its own errors, and nothing is
// added until someone asks for it.

test("the address of a project's errors is suggested until it has a check", async ({ request }) => {
  await ensureContractTestActor();
  const headers = {
    Cookie: `fd_session=${await mintTestSession({ ...CONTRACT_TEST_ACTOR, role: "member" })}`,
  };
  const created = await request.post("/api/internal/v1/projects", {
    headers,
    data: { name: `contract-suggest-${crypto.randomUUID().slice(0, 8)}` },
  });
  const { id, dsn } = await created.json() as { id: string; dsn: string };
  const checksUrl = `/api/internal/v1/checks?project=${id}`;
  const read = async () => await (await request.get(checksUrl, { headers })).json();

  expect(await read()).toEqual({ checks: [], suggestedTarget: null });

  await sendError(request, id, dsn, "http://localhost:5173/cart", "production");
  await sendError(request, id, dsn, "https://preview.shop.dev/cart", "preview");
  expect(await read()).toEqual({ checks: [], suggestedTarget: null });

  await sendError(request, id, dsn, "https://shop.dev/cart?token=secret", "production");
  expect(await read()).toEqual({ checks: [], suggestedTarget: "https://shop.dev" });

  const added = await request.post(checksUrl, {
    headers,
    data: { name: "shop.dev", type: "http", target: "https://shop.dev", intervalSeconds: 60 },
  });
  expect(added.status()).toBe(201);
  const after = await read();
  expect(after.checks).toHaveLength(1);
  expect(after.suggestedTarget).toBeNull();
});

async function sendError(
  request: APIRequestContext,
  projectId: string,
  dsn: string,
  url: string,
  environment: string,
): Promise<void> {
  const event_id = crypto.randomUUID().replaceAll("-", "");
  const payload = JSON.stringify({
    event_id,
    level: "error",
    environment,
    request: { url },
    exception: { values: [{ type: `Error ${event_id}`, value: "suggestion" }] },
  });
  const res = await request.post(
    `/api/${projectId}/envelope?sentry_key=${new URL(dsn).username}&sentry_version=7`,
    {
      data: [
        JSON.stringify({ event_id }),
        JSON.stringify({ type: "event", length: new TextEncoder().encode(payload).length }),
        payload,
      ].join("\n"),
    },
  );
  expect(res.status()).toBe(200);
}
