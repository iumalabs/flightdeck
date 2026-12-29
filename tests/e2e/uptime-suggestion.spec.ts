import { expect, test } from "@playwright/test";
import { mintTestSession } from "./support/session.ts";
import { CONTRACT_TEST_ACTOR, ensureContractTestActor } from "../contract/support/seed-actor.ts";

// issue #261: the form does not let the address be forgotten, and a project without checks offers the
// address its errors come from.

test("a project needs an address or an explicit choice, and its errors suggest one later", async ({ browser, baseURL, request }) => {
  await ensureContractTestActor();
  const value = await mintTestSession({ ...CONTRACT_TEST_ACTOR, role: "member" });
  const context = await browser.newContext();
  await context.addCookies([{ name: "fd_session", value, url: baseURL!, sameSite: "Lax" }]);
  const page = await context.newPage();
  await page.goto("/web-app/settings");

  const name = `e2e-suggest-${crypto.randomUUID().slice(0, 8)}`;
  const address = page.getByLabel("Service URL");
  await page.getByLabel("Project name", { exact: true }).fill(name);
  await page.getByRole("button", { name: "Create project" }).click();
  await expect(address).toBeFocused();
  await expect(page.getByRole("heading", { name })).toBeHidden();

  await page.getByLabel("This project has no public URL").check();
  await expect(address).toBeDisabled();
  await page.getByRole("button", { name: "Create project" }).click();
  await expect(page.getByRole("heading", { name })).toBeVisible();
  await expect(page.getByText("Uptime checks added:")).toBeHidden();

  const dsn = new URL((await page.getByLabel("DSN", { exact: true }).first().innerText()).trim());
  const event_id = crypto.randomUUID().replaceAll("-", "");
  const payload = JSON.stringify({
    event_id,
    environment: "production",
    request: { url: "https://shop.dev/cart" },
    exception: { values: [{ type: "TypeError", value: "suggestion" }] },
  });
  const sent = await request.post(
    `/api${dsn.pathname}/envelope?sentry_key=${dsn.username}&sentry_version=7`,
    { data: `${JSON.stringify({ event_id })}\n{"type":"event"}\n${payload}` },
  );
  expect(sent.status()).toBe(200);

  await page.getByRole("link", { name: "Overview", exact: true }).click();
  await expect(page.getByText("https://shop.dev", { exact: true })).toBeVisible();
  await page.getByRole("link", { name: "Uptime", exact: true }).click();
  await expect(page.getByText("https://shop.dev", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Monitor this address" }).click();
  await expect(page.getByRole("link", { name: "shop.dev", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Monitor this address" })).toBeHidden();
  await context.close();
});
