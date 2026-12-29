import { expect, test } from "@playwright/test";
import { mintTestSession } from "./support/session.ts";
import { CONTRACT_TEST_ACTOR, ensureContractTestActor } from "../contract/support/seed-actor.ts";

test("a project is deleted from Settings only after its name is typed (issue #150)", async ({ browser, baseURL }) => {
  await ensureContractTestActor();
  const context = await browser.newContext();
  const value = await mintTestSession({ ...CONTRACT_TEST_ACTOR, role: "member" });
  await context.addCookies([{ name: "fd_session", value, url: baseURL, sameSite: "Lax" }]);
  const name = `delete-${crypto.randomUUID().slice(0, 8)}`;
  const page = await context.newPage();
  await page.goto("/web-app/settings");

  const createProject = async () => {
    await page.getByLabel("Project name", { exact: true }).fill(name);
    await page.getByLabel("This project has no public URL").check();
    await page.getByRole("button", { name: "Create project" }).click();
  };
  await createProject();
  await expect(page.getByRole("heading", { name })).toBeVisible();
  await createProject();
  await expect(page.getByText("A project with this name already exists.")).toBeVisible();

  const button = page.getByRole("button", { name: "Delete project" });
  const confirmation = page.getByLabel(`Type ${name} to confirm`);
  await expect(button).toBeDisabled();
  await confirmation.fill(name.slice(0, -1));
  await expect(button).toBeDisabled();
  await confirmation.fill(name);
  await button.click();

  await expect(page.getByText(`Project ${name} deleted.`)).toBeVisible();
  await expect(page.getByRole("heading", { name })).toBeHidden();
  await page.reload();
  await expect(page.getByRole("heading", { name: "Settings" })).toBeVisible();
  await expect(page.getByRole("heading", { name })).toBeHidden();
  await context.close();
});
