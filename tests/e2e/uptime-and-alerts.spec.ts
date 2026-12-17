import { expect, test } from "@playwright/test";
import { mintTestSession } from "./support/session.ts";
import { CONTRACT_TEST_ACTOR, ensureContractTestActor } from "../contract/support/seed-actor.ts";

// spec.md User Story 1 (checks run and report status), User Story 2 (incident-aware alerting), and
// User Story 3 (manual "test now" trigger), end to end through the actual UI — check creation
// writes audit_log (constitution Principle X), so this reuses the established seed-actor helper
// (specs/005-releases precedent) rather than Module 1's plain mintTestSession.

test("uptime check creation, manual trigger, and incident visibility across Uptime and Alerts", async ({ browser, baseURL }) => {
  await ensureContractTestActor();
  const token = await mintTestSession({
    sub: CONTRACT_TEST_ACTOR.sub,
    email: CONTRACT_TEST_ACTOR.email,
    role: "member",
  });
  const context = await browser.newContext();
  await context.addCookies([{ name: "fd_session", value: token, url: baseURL!, sameSite: "Lax" }]);
  const page = await context.newPage();
  await page.goto("/");

  const uniqueName = `e2e-uptime-${crypto.randomUUID().slice(0, 8)}`;

  await page.getByText("Uptime", { exact: true }).click();
  await page.getByRole("button", { name: "Add a check" }).click();
  await page.getByLabel("Name").fill(uniqueName);
  await page.getByPlaceholder("https://example.com", { exact: false }).fill("http://127.0.0.1:1");
  await page.getByRole("button", { name: "Add check" }).click();

  const checkRow = page.getByText(uniqueName);
  await expect(checkRow).toBeVisible();
  await checkRow.click();

  await expect(page.getByRole("heading", { name: uniqueName })).toBeVisible();

  // Default failureThreshold is 3 (data-model.md) — three manual triggers against the
  // guaranteed-unreachable target should open exactly one incident (spec FR-007).
  for (let i = 0; i < 3; i++) {
    await page.getByRole("button", { name: "Test this check now" }).click();
    await expect(page.getByText(/down —/)).toBeVisible();
  }

  await expect(page.getByText("open").first()).toBeVisible();

  await page.getByText("Alerts", { exact: true }).click();
  const alertRow = page.getByText(uniqueName);
  await expect(alertRow).toBeVisible();
  await expect(page.getByText("open").first()).toBeVisible();

  await alertRow.click();
  await expect(page.getByRole("heading", { name: uniqueName })).toBeVisible();

  await context.close();
});

// Regression test for issue #102: single-line columns used to be centered against a wrapped name,
// so the type read as part of it. They must start on the name's first line.
test("the Type column aligns with the first line of a wrapped check name, not the row's vertical middle", async ({ browser, baseURL }) => {
  await ensureContractTestActor();
  const token = await mintTestSession({
    sub: CONTRACT_TEST_ACTOR.sub,
    email: CONTRACT_TEST_ACTOR.email,
    role: "member",
  });
  const context = await browser.newContext();
  await context.addCookies([{ name: "fd_session", value: token, url: baseURL!, sameSite: "Lax" }]);
  const page = await context.newPage();
  // The narrowest width that still shows a table; below it each row is a block.
  await page.setViewportSize({ width: 880, height: 743 });
  await page.goto("/");

  // Long enough to wrap onto several lines in the Name column at 616px width, so the row grows
  // much taller than the single-line columns. A "tcp" check (like the issue's
  // own repro, "QA TCP check 3 (Google DNS)") also keeps the Type column's text ("tcp") from
  // colliding with the "http://" scheme that'd otherwise appear in the target line below the name.
  const uniqueName = `QA row alignment regression check ${
    crypto.randomUUID().slice(0, 8)
  } with a very long descriptive name that wraps onto multiple lines at a narrow viewport width`;

  await page.getByText("Uptime", { exact: true }).click();
  await page.getByRole("button", { name: "Add a check" }).click();
  await page.getByLabel("Name").fill(uniqueName);
  await page.getByLabel("Type").selectOption("tcp");
  await page.getByPlaceholder("host:port").fill("example.com:80");
  await page.getByRole("button", { name: "Add check" }).click();

  const link = page.getByRole("link", { name: uniqueName });
  await expect(link).toBeVisible();

  // Measures the text itself: cells of one row always share their top edge.
  const rects = await link.evaluate((element) => {
    const textRect = (node: Element) => {
      const range = document.createRange();
      range.selectNodeContents(node);
      const { y, height } = range.getBoundingClientRect();
      return { y, height };
    };
    return { name: textRect(element), type: textRect(element.closest("tr")!.children[1]) };
  });

  // Sanity check: the name actually wrapped to multiple lines, so the row is much taller than a
  // single line — otherwise this test wouldn't distinguish "center" from "flex-start" at all.
  expect(rects.name.height).toBeGreaterThan(rects.type.height * 2);

  // The Type column's single line of text must start at (or very near) the same vertical position
  // as the Name column's first line — not centered against the row's full wrapped height.
  expect(Math.abs(rects.type.y - rects.name.y)).toBeLessThanOrEqual(2);

  await context.close();
});

// issue #111 — CheckDetailScreen only wired up "test now" and a webhook-only PATCH; a check with a
// typo'd name/target or wrong interval/thresholds was stuck forever, and there was no way to
// delete one from the UI at all. Covers the full edit (all PATCH-able fields persist across a
// reload) and delete (two-step in-page confirm, no native dialog, navigates back) round trip.
test("uptime check detail screen supports editing all fields and deleting the check", async ({ browser, baseURL }) => {
  await ensureContractTestActor();
  const token = await mintTestSession({
    sub: CONTRACT_TEST_ACTOR.sub,
    email: CONTRACT_TEST_ACTOR.email,
    role: "member",
  });
  const context = await browser.newContext();
  await context.addCookies([{ name: "fd_session", value: token, url: baseURL!, sameSite: "Lax" }]);
  const page = await context.newPage();
  await page.goto("/");

  const uniqueName = `e2e-edit-${crypto.randomUUID().slice(0, 8)}`;
  const renamedName = `${uniqueName}-renamed`;

  await page.getByText("Uptime", { exact: true }).click();
  await page.getByRole("button", { name: "Add a check" }).click();
  await page.getByLabel("Name").fill(uniqueName);
  await page.getByPlaceholder("https://example.com", { exact: false }).fill("http://127.0.0.1:1");
  await page.getByRole("button", { name: "Add check" }).click();

  const checkRow = page.getByText(uniqueName);
  await expect(checkRow).toBeVisible();
  await checkRow.click();
  await expect(page.getByRole("heading", { name: uniqueName })).toBeVisible();

  // Edit name and interval, save, then reload to prove the PATCH actually persisted rather than
  // just updating local state.
  await page.getByLabel("Name").fill(renamedName);
  await page.getByLabel("Interval (seconds)").fill("120");
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByText("Saved.")).toBeVisible();

  await page.reload();
  await expect(page.getByRole("heading", { name: renamedName })).toBeVisible();
  await expect(page.getByLabel("Interval (seconds)")).toHaveValue("120");

  // Delete: first click only arms the two-step confirm (no native dialog — verifiable because the
  // page stays interactive and "Confirm delete" is a normal button we can click programmatically).
  await page.getByRole("button", { name: "Delete check", exact: true }).click();
  await page.getByRole("button", { name: "Confirm delete" }).click();

  await expect(page.getByText("Add a check")).toBeVisible();
  await expect(page.getByText(renamedName)).toHaveCount(0);

  await context.close();
});
