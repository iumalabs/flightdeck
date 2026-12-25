import { expect, test } from "@playwright/test";
import { getDsnKey } from "../contract/support/dsn-key.ts";
import { mintTestSession } from "./support/session.ts";

test("every stored event of an issue can be opened, stepped through, and linked to", async ({ browser, request, baseURL }) => {
  const dsnKey = await getDsnKey();
  const title = `events-${crypto.randomUUID().slice(0, 8)}`;
  for (const name of ["first", "second", "third"]) {
    const id = crypto.randomUUID();
    const payload = JSON.stringify({
      event_id: id,
      environment: `env-${name}`,
      user: { email: `${name}@example.com` },
      tags: { attempt: `tag-${name}` },
      exception: {
        values: [{
          type: title,
          value: "seeded",
          stacktrace: { frames: [{ filename: "pay.js", function: "pay", in_app: true }] },
        }],
      },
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
  }

  const context = await browser.newContext();
  const token = await mintTestSession({ sub: "e2e", email: "e2e@example.com", role: "member" });
  await context.addCookies([{ name: "fd_session", value: token, url: baseURL!, sameSite: "Lax" }]);
  const page = await context.newPage();
  await page.goto("/web-app/issues");
  await page.getByRole("link").filter({ hasText: title }).click();

  const bar = page.getByRole("navigation", { name: "Events" });
  const facts = page.getByLabel("Issue facts");
  await expect(facts.getByText("env-third")).toBeVisible();
  await expect(bar.getByText("Latest", { exact: true })).toBeVisible();
  await expect(bar.getByRole("link", { name: "Newer" })).toHaveCount(0);

  await bar.getByRole("link", { name: "Older" }).click();
  await expect(facts.getByText("env-second")).toBeVisible();
  await expect(facts.getByText("tag-second")).toBeVisible();
  await bar.getByRole("link", { name: "Older" }).click();
  await expect(facts.getByText("env-first")).toBeVisible();
  await expect(bar.getByRole("link", { name: "Older" })).toHaveCount(0);

  // The address leads to the same event, and going back returns to the one before.
  await page.reload();
  await expect(facts.getByText("env-first")).toBeVisible();
  await expect(page.getByRole("row").filter({ hasText: "first@example.com" }))
    .toHaveAttribute("aria-current", "true");
  await page.goBack();
  await expect(facts.getByText("env-second")).toBeVisible();

  await page.getByRole("row").filter({ hasText: "third@example.com" }).getByRole("link").click();
  await expect(facts.getByText("env-third")).toBeVisible();
  await expect(bar.getByText("Latest", { exact: true })).toBeVisible();

  const issueUrl = page.url().split("/events/")[0];
  await page.goto(`${issueUrl}/events/does-not-exist`);
  await expect(page.getByText("This event is no longer stored")).toBeVisible();
  await page.getByRole("link", { name: "Show the latest event" }).click();
  await expect(facts.getByText("env-third")).toBeVisible();

  const api = issueUrl.replace("/web-app/", "/api/internal/v1/");
  expect((await request.get(`${api}/events`)).status()).toBe(403);
  const headers = { Cookie: `fd_session=${token}` };
  expect((await request.get(`${api}/events`, { headers })).status()).toBe(200);
  const other = `${baseURL}/api/internal/v1/issues/does-not-exist/events`;
  expect((await request.get(other, { headers })).status()).toBe(404);
  await context.close();
});
