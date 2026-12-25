import { expect, test } from "@playwright/test";
import { mintTestSession } from "./support/session.ts";
import { CONTRACT_TEST_ACTOR, ensureContractTestActor } from "../contract/support/seed-actor.ts";
import { startFakeTelegram } from "../contract/support/telegram.ts";

test("a project is connected to a Telegram chat from a link that names it, tested, and disconnected", async ({ browser, baseURL }) => {
  await ensureContractTestActor();
  const telegram = startFakeTelegram();
  try {
    const context = await browser.newContext();
    const value = await mintTestSession({ ...CONTRACT_TEST_ACTOR, role: "member" });
    await context.addCookies([{ name: "fd_session", value, url: baseURL, sameSite: "Lax" }]);
    const name = `telegram-${crypto.randomUUID().slice(0, 8)}`;
    const created = await context.request.post(`${baseURL}/api/internal/v1/projects`, {
      data: { name },
    });
    const project = await created.json();

    const page = await context.newPage();
    await page.goto(`/web-app/settings/integrations?project=${project.id}`);
    await page.getByRole("button", { name: "Find chats" }).click();
    // The parameter is consumed, so a reload does not undo a later switch of project.
    await expect(page).toHaveURL(/\/web-app\/settings\/integrations$/);

    await page.getByRole("button", { name: "Send alerts to Ops" }).click();
    await expect(page.getByText(`Alerts for ${name} go to Ops.`)).toBeVisible();
    expect(telegram.sent[0].text).toContain(name);

    await page.getByRole("button", { name: "Send a test message" }).click();
    await expect(page.getByText("Test message sent.")).toBeVisible();
    expect(telegram.sent).toHaveLength(2);

    await page.getByRole("button", { name: "Disconnect Telegram" }).click();
    await expect(page.getByRole("button", { name: "Find chats" })).toBeVisible();
  } finally {
    await telegram.stop();
  }
});

test("signing in from an app page returns to that page", async ({ page }) => {
  await page.goto("/web-app/issues/abc?project=1");
  const link = page.locator('a[href^="/login"]').first();
  await expect(link).toHaveAttribute("href", /^\/login\?next=%2Fweb-app%2Fissues%2Fabc/);
});
