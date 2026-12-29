import { expect, test } from "@playwright/test";
import { executeSql } from "../support/d1.ts";
import {
  CONTRACT_TEST_ACTOR,
  ensureContractTestActor,
  seedMember,
} from "../contract/support/seed-actor.ts";
import { startFakeGithub } from "../contract/support/github.ts";
import { mintTestSession } from "./support/session.ts";

// Issue #254.
test("an issue offers a filled-in GitHub form once a repository is connected", async ({ browser, baseURL }) => {
  const id = crypto.randomUUID();
  const [[project]] = await executeSql(
    `INSERT INTO projects (name, dsn_public_key) VALUES ('GitHub ${id}', '${id}') RETURNING id`,
  );
  await executeSql(
    `INSERT INTO issues (id, project_id, fingerprint, title, level, event_count)
     VALUES ('${id}', ${project}, '${id}', 'TypeError: @octocat is undefined', 'error', 1)`,
  );
  const payload = JSON.stringify({
    user: { email: "ann@example.com" },
    exception: {
      values: [{
        type: "TypeError",
        stacktrace: { frames: [{ filename: "src/cart.ts", function: "total", lineno: 7 }] },
      }],
    },
  });
  await executeSql(
    `INSERT INTO events (id, issue_id, project_id, sdk_event_id, release, environment, payload)
     VALUES ('${id}', '${id}', ${project}, '${id}', '1.2.3', 'production', '${payload}')`,
  );

  const token = await mintTestSession({
    sub: "e2e-github-issue",
    email: "github-issue@example.com",
    role: "member",
  });
  const context = await browser.newContext();
  await context.addCookies([{ name: "fd_session", value: token, url: baseURL!, sameSite: "Lax" }]);
  const page = await context.newPage();
  const address = `/web-app/issues/${id}?project=${project}`;
  const button = page.getByRole("link", { name: "Create GitHub issue" });

  await page.goto(address);
  await expect(page.getByRole("button", { name: "Resolve", exact: true })).toBeVisible();
  await expect(button).toHaveCount(0);

  await executeSql(
    `INSERT INTO repository_connections (project_id, owner, repo, installation_id)
     VALUES (${project}, 'example', 'app', NULL)`,
  );
  await page.goto(address);
  const form = new URL((await button.getAttribute("href"))!);
  expect(form.origin + form.pathname).toBe("https://github.com/example/app/issues/new");
  expect(form.searchParams.get("title")).toBe("TypeError: @octocat is undefined");
  const body = form.searchParams.get("body")!;
  expect(body).toContain("at total (src/cart.ts:7)");
  expect(body).toContain("release: 1.2.3");
  expect(body).not.toContain("ann@example.com");

  // The link in the form leads back to the issue, in the right project.
  await page.goto(body.match(/\[Open in FlightDeck\]\((.+)\)/)![1]);
  await expect(page.getByRole("heading", { name: "TypeError: @octocat is undefined" }))
    .toBeVisible();
  await context.close();
});

test("an admin connects a repository from an issue, without the GitHub App", async ({ browser, baseURL }) => {
  await ensureContractTestActor();
  const id = crypto.randomUUID();
  const [[project]] = await executeSql(
    `INSERT INTO projects (name, dsn_public_key) VALUES ('Connect ${id}', '${id}') RETURNING id`,
  );
  await executeSql(
    `INSERT INTO issues (id, project_id, fingerprint, title, level, event_count)
     VALUES ('${id}', ${project}, '${id}', 'Error: not connected yet', 'error', 1)`,
  );
  const open = async (role: "admin" | "member") => {
    const person = role === "admin" ? CONTRACT_TEST_ACTOR : await seedMember();
    const token = await mintTestSession({ ...person, role });
    const context = await browser.newContext();
    await context.addCookies([{
      name: "fd_session",
      value: token,
      url: baseURL!,
      sameSite: "Lax",
    }]);
    const page = await context.newPage();
    await page.goto(`/web-app/issues/${id}?project=${project}`);
    await expect(page.getByRole("button", { name: "Resolve", exact: true })).toBeVisible();
    return page;
  };

  // A member could not change the setting.
  const member = await open("member");
  await expect(member.getByRole("link", { name: "Connect GitHub" })).toHaveCount(0);

  const page = await open("admin");
  await page.getByRole("link", { name: "Connect GitHub" }).click();
  await expect(page.getByRole("button", { name: "Disconnect repository" })).toHaveCount(0);
  await page.getByLabel("Owner").fill("example/app");
  await page.getByLabel("Repository", { exact: true }).fill("app");
  await page.getByRole("button", { name: "Connect repository" }).click();
  await expect(page.getByText("This is not a valid GitHub owner.")).toBeVisible();
  await page.getByLabel("Owner").fill("example");
  await page.getByRole("button", { name: "Connect repository" }).click();
  await expect(page.getByText("Repository connected.")).toBeVisible();
  await expect(page.getByRole("link", { name: "example/app" }))
    .toHaveAttribute("href", "https://github.com/example/app");

  // The stored values are there again after a reload.
  await page.reload();
  await expect(page.getByLabel("Repository", { exact: true })).toHaveValue("app");
  await page.goto(`/web-app/issues/${id}?project=${project}`);
  await expect(page.getByRole("link", { name: "Create GitHub issue" })).toBeVisible();

  await page.goto("/web-app/settings/integrations");
  await page.getByRole("button", { name: "Disconnect repository" }).click();
  await page.getByRole("button", { name: "Confirm disconnect" }).click();
  await expect(page.getByText("Repository disconnected.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Connect repository" })).toBeVisible();
  await member.context().close();
  await page.context().close();
});

// Issue #251.
test("with the GitHub App, an issue is created after its text was checked", async ({ browser, baseURL }) => {
  const person = await seedMember();
  const id = crypto.randomUUID();
  const [[project]] = await executeSql(
    `INSERT INTO projects (name, dsn_public_key) VALUES ('App ${id}', '${id}') RETURNING id`,
  );
  await executeSql(
    `INSERT INTO issues (id, project_id, fingerprint, title, level, event_count)
     VALUES ('${id}', ${project}, '${id}', 'Error: no seat for ann@example.com', 'error', 1)`,
  );
  await executeSql(
    `INSERT INTO repository_connections (project_id, owner, repo, installation_id)
     VALUES (${project}, 'example', 'read-only', '1')`,
  );
  const token = await mintTestSession({ ...person, role: "member" });
  const context = await browser.newContext();
  await context.addCookies([{ name: "fd_session", value: token, url: baseURL!, sameSite: "Lax" }]);
  const page = await context.newPage();
  const github = startFakeGithub();
  try {
    await page.goto(`/web-app/issues/${id}?project=${project}`);
    const open = page.getByRole("button", { name: "Create GitHub issue" });
    const dialog = page.getByRole("dialog", { name: "Create GitHub issue" });
    const submit = dialog.getByRole("button", { name: "Create issue" });

    // Escape closes the dialog and returns to the button, without creating anything.
    await open.click();
    await expect(dialog.getByText("example/read-only")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(open).toBeFocused();

    // A refusal says why, keeps the text and offers the form on GitHub.
    await open.click();
    await dialog.getByLabel("Title").fill("Error: no seat");
    await submit.click();
    await expect(dialog.getByText("may not create issues in example/read-only")).toBeVisible();
    await expect(dialog.getByLabel("Title")).toHaveValue("Error: no seat");
    await expect(dialog.getByRole("link", { name: "Use the form on GitHub instead" }))
      .toHaveAttribute("href", /^https:\/\/github\.com\/example\/read-only\/issues\/new\?/);
    expect(github.created).toEqual([]);

    await executeSql(
      `UPDATE repository_connections SET repo = 'app' WHERE project_id = ${project}`,
    );
    await page.reload();
    await open.click();
    await dialog.getByLabel("Title").fill("Error: no seat");
    const description = dialog.getByLabel("Description");
    await expect(description).toHaveValue(/ann@example\.com[^]*\[Open in FlightDeck\]/);
    await description.fill("No seat was found.");
    await submit.click();
    await expect(page.getByText("GitHub issue #41 created.")).toBeVisible();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByRole("link", { name: "GitHub #41" }))
      .toHaveAttribute("href", "https://github.com/example/app/issues/41");
    await expect(open).toHaveCount(0);
    expect(github.created).toEqual([
      { repository: "example/app", title: "Error: no seat", body: "No seat was found." },
    ]);
  } finally {
    await github.stop();
    await context.close();
  }
});
