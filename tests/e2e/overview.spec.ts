import { expect, test } from "@playwright/test";
import { CONTRACT_TEST_ACTOR, ensureContractTestActor } from "../contract/support/seed-actor.ts";
import { mintTestSession } from "./support/session.ts";

test("Overview shows slow operations and feedback once a project sends them", async ({ browser, baseURL }) => {
  await ensureContractTestActor();
  const context = await browser.newContext();
  const value = await mintTestSession({ ...CONTRACT_TEST_ACTOR, role: "member" });
  await context.addCookies([{ name: "fd_session", value, url: baseURL, sameSite: "Lax" }]);
  const created = await context.request.post(`${baseURL}/api/internal/v1/projects`, {
    data: { name: `overview-${crypto.randomUUID().slice(0, 8)}` },
  });
  const project = await created.json();
  const key = new URL(project.dsn).username;

  const page = await context.newPage();
  await page.goto(`/web-app?project=${project.id}`);
  await expect(page.getByText("No errors received yet")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Uptime status" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Slowest operations" })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Latest feedback" })).toHaveCount(0);

  const send = async (type: string, payload: Record<string, unknown>) => {
    const id = crypto.randomUUID().replaceAll("-", "");
    const item = JSON.stringify({ event_id: id, ...payload });
    const length = new TextEncoder().encode(item).length;
    const res = await context.request.post(
      `/api/${project.id}/envelope?sentry_key=${key}&sentry_version=7`,
      {
        data: [JSON.stringify({ event_id: id }), JSON.stringify({ type, length }), item].join("\n"),
      },
    );
    expect(res.status()).toBe(200);
  };
  const end = Date.now() / 1000;
  for (const [transaction, seconds] of [["GET /quick", 0.1], ["POST /slow", 2]] as const) {
    await send("transaction", {
      type: "transaction",
      transaction,
      start_timestamp: end - seconds,
      timestamp: end,
      contexts: {
        trace: { trace_id: crypto.randomUUID().replaceAll("-", ""), span_id: "a1b2c3d4e5f60718" },
      },
      spans: [],
    });
  }
  await send("feedback", {
    contexts: { feedback: { message: "The cart is empty", name: "Ada", source: "widget" } },
  });

  const operations = page.getByRole("link").filter({ hasText: /GET \/quick|POST \/slow/ });
  await expect(async () => {
    await page.reload();
    await expect(operations).toHaveCount(2, { timeout: 1_000 });
  }).toPass({ timeout: 20_000 });
  await expect(operations.first()).toContainText("POST /slow");
  await expect(operations.first()).toContainText("2.0 s");
  await page.getByRole("link").filter({ hasText: "The cart is empty" }).click();
  await expect(page.getByRole("heading", { name: "Message from Ada" })).toBeVisible();
  await context.close();
});
