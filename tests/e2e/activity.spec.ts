import { expect, test } from "@playwright/test";
import { mintTestSession } from "./support/session.ts";
import { CONTRACT_TEST_ACTOR, ensureContractTestActor } from "../contract/support/seed-actor.ts";

test("changes appear in Activity, newest first and in pages, without webhook secrets (issue #194)", async ({ browser, baseURL }) => {
  await ensureContractTestActor();
  const context = await browser.newContext();
  const value = await mintTestSession({ ...CONTRACT_TEST_ACTOR, role: "member" });
  await context.addCookies([{ name: "fd_session", value, url: baseURL, sameSite: "Lax" }]);
  const api = `${baseURL}/api/internal/v1`;

  const name = `activity-${crypto.randomUUID().slice(0, 8)}`;
  const project = await (await context.request.post(`${api}/projects`, { data: { name } })).json();
  const check = await (await context.request.post(`${api}/checks?project=${project.id}`, {
    data: { name: "Root", type: "http", target: "https://example.com", intervalSeconds: 3600 },
  })).json();
  // One page is 50 records, so the project's creation ends up on the second one.
  for (let i = 0; i < 50; i++) {
    const res = await context.request.patch(`${api}/checks/${check.id}?project=${project.id}`, {
      data: { webhookUrl: `https://hooks.example.com/secret-${i}` },
    });
    expect(res.status()).toBe(200);
  }

  const raw = await (await context.request.get(`${api}/audit-log`)).text();
  expect(raw).toContain("https://hooks.example.com/…");
  expect(raw).not.toContain("secret-");
  expect((await context.request.get(`${api}/audit-log?before=x`)).status()).toBe(400);
  const anonymous = await browser.newContext();
  expect((await anonymous.request.get(`${api}/audit-log`)).status()).toBe(403);
  await anonymous.close();

  const page = await context.newPage();
  await page.goto("/web-app");
  await page.getByRole("link", { name: "Activity" }).click();
  await expect(page.getByRole("heading", { name: "Activity" })).toBeVisible();
  const items = page.getByRole("list", { name: "Activity" }).getByRole("listitem");
  await expect(items).toHaveCount(50);
  await expect(items.first()).toContainText(
    `${CONTRACT_TEST_ACTOR.email} changed an uptime check`,
  );
  await expect(items.filter({ hasText: name })).toHaveCount(0);

  await page.getByRole("button", { name: "Load older" }).click();
  await expect(items.filter({ hasText: name })).toContainText("created a project");
  await context.close();
});
