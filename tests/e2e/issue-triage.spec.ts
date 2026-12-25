import { expect, test } from "@playwright/test";
import { getDsnKey } from "../contract/support/dsn-key.ts";
import { CONTRACT_TEST_ACTOR, ensureContractTestActor } from "../contract/support/seed-actor.ts";
import { mintTestSession } from "./support/session.ts";

test("issues are selected, ignored together, reopened, and refresh without a reload", async ({ browser, request, baseURL }) => {
  await ensureContractTestActor();
  const dsnKey = await getDsnKey();
  const mark = `triage-${crypto.randomUUID().slice(0, 8)}`;
  const send = async (name: string) => {
    const id = crypto.randomUUID();
    const payload = JSON.stringify({
      event_id: id,
      exception: { values: [{ type: `${mark}-${name}`, value: "seeded" }] },
    });
    const length = new TextEncoder().encode(payload).length;
    const res = await request.post(`/api/1/envelope?sentry_key=${dsnKey}&sentry_version=7`, {
      data: [
        JSON.stringify({ event_id: id }),
        JSON.stringify({ type: "event", length }),
        payload,
      ].join("\n"),
    });
    expect(res.status()).toBe(200);
  };
  await send("one");
  await send("two");

  const context = await browser.newContext();
  const token = await mintTestSession({ ...CONTRACT_TEST_ACTOR, role: "member" });
  await context.addCookies([{ name: "fd_session", value: token, url: baseURL!, sameSite: "Lax" }]);
  const page = await context.newPage();
  await page.clock.install();
  await page.goto("/web-app/issues");
  await page.getByLabel("Search issues").fill(mark);
  await page.clock.runFor(1_000);
  const rows = page.getByRole("listitem").filter({ hasText: mark });
  await expect(rows).toHaveCount(2);

  // A new issue appears by itself; a failed refresh leaves the list alone.
  await send("three");
  await page.route("**/api/internal/v1/issues?*", (route) => route.fulfill({ status: 500 }));
  await page.clock.runFor(61_000);
  await expect(rows).toHaveCount(2);
  await page.unroute("**/api/internal/v1/issues?*");
  await page.clock.runFor(61_000);
  await expect(rows).toHaveCount(3);

  await page.getByRole("checkbox", { name: `Select ${mark}-one` }).check();
  await expect(page.getByText("1 selected")).toBeVisible();
  await page.getByRole("checkbox", { name: "1 selected" }).click();
  await expect(page.getByText("3 selected")).toBeVisible();
  await page.getByRole("button", { name: "Ignore", exact: true }).click();
  await expect(page.getByText("3 issues ignored.")).toBeVisible();
  await expect(page.getByText("No matching issues")).toBeVisible();

  await page.getByRole("button", { name: "Ignored", exact: true }).click();
  await expect(rows).toHaveCount(3);
  await page.getByRole("link").filter({ hasText: `${mark}-one` }).click();
  await expect(page.getByText("sends no alerts until you reopen it")).toBeVisible();
  await page.getByRole("button", { name: "Reopen" }).click();
  await page.getByRole("button", { name: "Ignore", exact: true }).click();
  await expect(page.getByRole("button", { name: "Reopen" })).toBeVisible();
  await context.close();
});
