import { expect, test } from "@playwright/test";
import type { Browser } from "@playwright/test";
import { mintTestSession } from "./support/session.ts";
import {
  CONTRACT_TEST_ACTOR,
  ensureContractTestActor,
  seedMember,
} from "../contract/support/seed-actor.ts";

async function openSettings(
  browser: Browser,
  baseURL: string | undefined,
  actor: { sub: string; email: string },
) {
  const context = await browser.newContext();
  const value = await mintTestSession({ ...actor, role: "member" });
  await context.addCookies([{ name: "fd_session", value, url: baseURL, sameSite: "Lax" }]);
  const page = await context.newPage();
  await page.goto("/web-app/settings");
  await expect(page.getByRole("heading", { name: "Settings", exact: true })).toBeVisible();
  return page;
}

test("an admin promotes a member, who then sees project settings (issue #191)", async ({ browser, baseURL }) => {
  await ensureContractTestActor();
  const member = await seedMember();

  const memberPage = await openSettings(browser, baseURL, member);
  await expect(memberPage.getByText("Project settings are managed by admins.")).toBeVisible();
  await expect(memberPage.getByRole("button", { name: "Create project" })).toBeHidden();
  await expect(memberPage.getByRole("button", { name: "Delete project" })).toBeHidden();
  // Neither a tab nor the address of an admin section shows more to a member.
  await expect(memberPage.getByRole("navigation", { name: "Settings sections" })).toBeHidden();
  await memberPage.goto("/web-app/settings/people");
  await expect(memberPage.getByText("Your account")).toBeVisible();
  await expect(memberPage.getByRole("heading", { name: "People" })).toBeHidden();

  const adminPage = await openSettings(browser, baseURL, CONTRACT_TEST_ACTOR);
  await adminPage.getByRole("link", { name: "People" }).click();
  const people = adminPage.getByRole("list", { name: "People" });
  await expect(people.getByRole("listitem").filter({ hasText: "(you)" }).getByRole("button"))
    .toHaveCount(0);
  const row = people.getByRole("listitem").filter({ hasText: member.email });
  await row.getByRole("button", { name: "Make admin" }).click();
  await expect(adminPage.getByText(`${member.email} is now an admin.`)).toBeVisible();
  await expect(row.getByRole("button", { name: "Make member" })).toBeVisible();

  await memberPage.goto("/web-app/settings");
  await expect(memberPage.getByRole("button", { name: "Create project" })).toBeVisible();
});

test("each section of Settings has its own address, which survives switching projects", async ({ browser, baseURL }) => {
  await ensureContractTestActor();
  const page = await openSettings(browser, baseURL, CONTRACT_TEST_ACTOR);
  const names = [1, 2].map((n) => `sections-${n}-${crypto.randomUUID().slice(0, 8)}`);
  for (const name of names) {
    const res = await page.request.post(`${baseURL}/api/internal/v1/projects`, { data: { name } });
    expect(res.status()).toBe(201);
  }
  await page.reload();
  const tabs = page.getByRole("navigation", { name: "Settings sections" });
  await expect(tabs.getByRole("link", { name: "Project" })).toHaveAttribute("aria-current", "page");
  await tabs.getByRole("link", { name: "Integrations" }).click();
  await expect(page).toHaveURL(/\/web-app\/settings\/integrations$/);
  for (const name of names) {
    await page.getByRole("button", { name: "Switch project" }).click();
    await page.getByRole("option", { name }).click();
    await expect(page.getByRole("heading", { name })).toBeVisible();
    await expect(page.getByRole("heading", { name: "GitHub" })).toBeVisible();
  }
  await page.goBack();
  await expect(page.getByRole("button", { name: "Create project" })).toBeVisible();
  await page.goto("/web-app/settings/nonsense");
  await expect(page.getByRole("button", { name: "Create project" })).toBeVisible();
});
