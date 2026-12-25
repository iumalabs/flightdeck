import { expect, test } from "@playwright/test";
import { mintTestSession } from "./support/session.ts";
import { CONTRACT_TEST_ACTOR, ensureContractTestActor } from "../contract/support/seed-actor.ts";

test("a sentry-cli token can still be revoked after the page is reloaded (issue #148)", async ({ browser, baseURL }) => {
  await ensureContractTestActor();
  const context = await browser.newContext();
  const value = await mintTestSession({ ...CONTRACT_TEST_ACTOR, role: "member" });
  await context.addCookies([{ name: "fd_session", value, url: baseURL, sameSite: "Lax" }]);
  const created = await context.request.post(`${baseURL}/api/internal/v1/projects`, {
    data: { name: `tokens-${crypto.randomUUID().slice(0, 8)}` },
  });
  const project = await created.json();

  const page = await context.newPage();
  await page.goto(`/web-app/settings/integrations?project=${project.id}`);
  await expect(page.getByText("No active tokens.")).toBeVisible();
  await page.getByRole("button", { name: "Generate token" }).click();
  const rows = page.getByRole("list", { name: "Active tokens" }).getByRole("listitem");
  await expect(rows).toHaveCount(1);

  const listed = await context.request.get(
    `${baseURL}/api/internal/v1/projects/${project.id}/api-tokens`,
  );
  expect(Object.keys((await listed.json())[0]).sort()).toEqual(["createdAt", "createdBy", "id"]);

  await page.reload();
  await rows.getByRole("button", { name: "Revoke" }).click();
  await rows.getByRole("button", { name: "Confirm revoke" }).click();
  await expect(page.getByText("No active tokens.")).toBeVisible();
});
