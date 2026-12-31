import { Buffer } from "node:buffer";
import { expect, test } from "@playwright/test";
import { mintTestSession } from "./support/session.ts";
import { CONTRACT_TEST_ACTOR, ensureContractTestActor } from "../contract/support/seed-actor.ts";

test("stored source maps are listed with their size and can be deleted (issue #240)", async ({ browser, baseURL }) => {
  await ensureContractTestActor();
  const context = await browser.newContext();
  const value = await mintTestSession({ ...CONTRACT_TEST_ACTOR, role: "member" });
  await context.addCookies([{ name: "fd_session", value, url: baseURL, sameSite: "Lax" }]);
  const created = await context.request.post(`${baseURL}/api/internal/v1/projects`, {
    data: { name: `maps-${crypto.randomUUID().slice(0, 8)}` },
  });
  const project = await created.json();

  const page = await context.newPage();
  await page.goto(`/web-app/settings/integrations?project=${project.id}`);
  await expect(page.getByText("No source maps stored.")).toBeVisible();

  const map = JSON.stringify({ version: 3, sources: ["app.ts"], names: [], mappings: "AAAA" });
  await page.getByLabel("Release").fill("1.0.0");
  await page.getByLabel("Path of the minified file").fill("app.min.js");
  await page.getByLabel("Source map file").setInputFiles({
    name: "app.min.js.map",
    mimeType: "application/json",
    buffer: Buffer.from(map),
  });
  await page.getByRole("button", { name: "Upload", exact: true }).click();

  const rows = page.getByRole("list", { name: "Source map uploads" }).getByRole("listitem");
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText("Release 1.0.0");
  await expect(rows).toContainText(`1 file, ${map.length} B`);

  await page.reload();
  await rows.getByRole("button", { name: "Delete" }).click();
  await rows.getByRole("button", { name: "Confirm delete" }).click();
  await expect(page.getByText("No source maps stored.")).toBeVisible();
});
