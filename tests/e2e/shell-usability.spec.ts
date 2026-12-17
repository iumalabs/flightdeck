import { expect, test } from "@playwright/test";
import type { Browser, Page } from "@playwright/test";
import { mintTestSession } from "./support/session.ts";
import { getDsnKey } from "../contract/support/dsn-key.ts";
import { CONTRACT_TEST_ACTOR, ensureContractTestActor } from "../contract/support/seed-actor.ts";

async function signedInPage(browser: Browser, baseURL: string, options = {}): Promise<Page> {
  const context = await browser.newContext(options);
  const value = await mintTestSession({ ...CONTRACT_TEST_ACTOR, role: "member" });
  await context.addCookies([{ name: "fd_session", value, url: baseURL, sameSite: "Lax" }]);
  return await context.newPage();
}

test("a stack trace opens on the app frame with its source and local variables", async ({ browser, request, baseURL }) => {
  await ensureContractTestActor();
  const eventId = crypto.randomUUID();
  const title = `e2e-stack-${eventId}`;
  const payload = JSON.stringify({
    event_id: eventId,
    level: "error",
    exception: {
      values: [{
        type: title,
        value: "boom",
        stacktrace: {
          frames: [
            { filename: "server.py", function: "serve_forever", in_app: false, lineno: 1 },
            {
              filename: "cart.py",
              function: "checkout",
              in_app: true,
              lineno: 42,
              pre_context: ["def checkout(cart):"],
              context_line: "    total = cart.items[0].price",
              post_context: ["    return total"],
              vars: { cart_size: 0 },
            },
          ],
        },
      }],
    },
  });
  const length = new TextEncoder().encode(payload).length;
  const ingest = await request.post(
    `/api/1/envelope?sentry_key=${await getDsnKey()}&sentry_version=7`,
    {
      data: [
        JSON.stringify({ event_id: eventId }),
        JSON.stringify({ type: "event", length }),
        payload,
      ].join("\n"),
    },
  );
  expect(ingest.status()).toBe(200);

  const page = await signedInPage(browser, baseURL!);
  await page.goto("/web-app/issues");
  await page.getByLabel("Search issues").fill("nothing-has-this-title");
  await expect(page.getByText("No matching issues")).toBeVisible();
  await page.getByLabel("Search issues").fill(title);
  await page.getByRole("link").filter({ hasText: title }).click();

  await expect(page.getByText("total = cart.items[0].price")).toBeVisible();
  await expect(page.getByText("cart_size")).toBeVisible();
  await expect(page.getByText("serve_forever")).toHaveCount(0);
  await page.getByRole("button", { name: "Show 1 library frame" }).click();
  await expect(page.getByText("serve_forever")).toBeVisible();

  await page.getByRole("button", { name: "Resolve", exact: true }).click();
  await page.getByRole("button", { name: "Reopen" }).click();
  await expect(page.getByRole("button", { name: "Resolve", exact: true })).toBeVisible();

  // The search is still there after going back.
  await page.getByText("← Back to Issues").click();
  await expect(page.getByLabel("Search issues")).toHaveValue(title);
  await page.context().close();
});

test("on a phone the menu opens, navigates and closes, and no screen scrolls sideways", async ({ browser, baseURL }) => {
  const page = await signedInPage(browser, baseURL!, { viewport: { width: 390, height: 844 } });
  await page.goto("/web-app");
  for (
    const label of [
      "Issues",
      "Traces",
      "Logs",
      "Releases",
      "Uptime",
      "Feedback",
      "Alerts",
      "Settings",
      "Install SDK",
      "Overview",
    ]
  ) {
    await page.getByRole("button", { name: "Open menu" }).click();
    await page.getByRole("link", { name: label, exact: true }).click();
    await expect(page.getByRole("link", { name: label, exact: true })).toBeHidden();
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    const overflow = await page.evaluate(() =>
      document.documentElement.scrollWidth - document.documentElement.clientWidth
    );
    expect(overflow, `${label} overflows`).toBeLessThanOrEqual(0);
  }
  await page.getByRole("button", { name: "Open menu" }).click();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("button", { name: "Open menu" })).toBeFocused();
  await page.context().close();
});

test("a failed request is shown as an error that can be retried, not as an empty list", async ({ browser, baseURL }) => {
  const page = await signedInPage(browser, baseURL!);
  await page.route("**/api/internal/v1/issues?*", (route) => route.fulfill({ status: 500 }));
  await page.goto("/web-app/issues");
  await expect(page.getByText("Couldn't load issues")).toBeVisible();
  await expect(page.getByText("No issues yet")).toHaveCount(0);
  await page.unroute("**/api/internal/v1/issues?*");
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByText("Couldn't load issues")).toHaveCount(0);
  await page.context().close();
});

test("every list and detail page reports a failed request instead of looking empty", async ({ browser, baseURL }) => {
  const page = await signedInPage(browser, baseURL!);
  await page.route(
    /\/api\/internal\/v1\/(traces|logs|releases|checks|feedback|incidents)/,
    (route) => route.fulfill({ status: 500 }),
  );
  for (
    const path of [
      "traces",
      "traces/x",
      "releases",
      "releases/x",
      "uptime",
      "uptime/x",
      "feedback",
      "feedback/x",
      "alerts",
    ]
  ) {
    await page.goto(`/web-app/${path}`);
    await expect(page.getByText(/^Couldn't load/), path).toBeVisible();
    await expect(page.getByRole("button", { name: "Try again" })).toBeVisible();
  }
  await page.goto("/web-app/logs");
  await page.getByText("Search", { exact: true }).click();
  await expect(page.getByText("Couldn't load logs")).toBeVisible();
  await page.context().close();
});

test("the chosen theme is kept and leaves the marketing site dark", async ({ browser, baseURL }) => {
  const page = await signedInPage(browser, baseURL!, { colorScheme: "dark" });
  await page.goto("/web-app");
  await page.getByRole("button", { name: "Light" }).click();
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await page.goto("/docs");
  await expect(page.getByRole("heading", { name: "Docs" })).toBeVisible();
  await expect(page.locator("html")).not.toHaveAttribute("data-theme");
  await page.context().close();
});
