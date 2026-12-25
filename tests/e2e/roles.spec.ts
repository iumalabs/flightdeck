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
  await expect(memberPage.getByRole("heading", { name: "People" })).toBeHidden();

  const adminPage = await openSettings(browser, baseURL, CONTRACT_TEST_ACTOR);
  const people = adminPage.getByRole("list", { name: "People" });
  await expect(people.getByRole("listitem").filter({ hasText: "(you)" }).getByRole("button"))
    .toHaveCount(0);
  const row = people.getByRole("listitem").filter({ hasText: member.email });
  await row.getByRole("button", { name: "Make admin" }).click();
  await expect(adminPage.getByText(`${member.email} is now an admin.`)).toBeVisible();
  await expect(row.getByRole("button", { name: "Make member" })).toBeVisible();

  await memberPage.reload();
  await expect(memberPage.getByRole("button", { name: "Create project" })).toBeVisible();
});
