import { expect, test } from "@playwright/test";
import { mintTestSession } from "./support/session.ts";
import { CONTRACT_TEST_ACTOR, ensureContractTestActor } from "../contract/support/seed-actor.ts";

test("a DSN is replaced and the old one revoked from Settings (issue #192)", async ({ browser, baseURL }) => {
  await ensureContractTestActor();
  const context = await browser.newContext();
  const value = await mintTestSession({ ...CONTRACT_TEST_ACTOR, role: "member" });
  await context.addCookies([{ name: "fd_session", value, url: baseURL, sameSite: "Lax" }]);
  const created = await context.request.post(`${baseURL}/api/internal/v1/projects`, {
    data: { name: `dsn-${crypto.randomUUID().slice(0, 8)}` },
  });
  const project = await created.json();

  const page = await context.newPage();
  await page.goto(`/web-app/settings?project=${project.id}`);
  const dsn = page.getByLabel("DSN", { exact: true });
  await expect(dsn).toHaveText(project.dsn);

  await page.getByRole("button", { name: "Replace DSN" }).click();
  await page.getByRole("button", { name: "Create new DSN" }).click();
  await expect(page.getByText("New DSN created. The old one still works.")).toBeVisible();
  await expect(dsn).not.toHaveText(project.dsn);

  await page.reload();
  await page.getByRole("button", { name: "Revoke old DSN" }).click();
  await page.getByRole("button", { name: "Confirm revoke" }).click();
  await expect(page.getByText("The old DSN is revoked.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Replace DSN" })).toBeVisible();
  await context.close();
});
