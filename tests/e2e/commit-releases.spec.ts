import { expect, test } from "@playwright/test";
import { executeSql } from "../support/d1.ts";
import { mintTestSession } from "./support/session.ts";

// Issue #227: a project whose SDK sends the commit hash as its release.
test("a release named after a commit is shown as a commit and links to GitHub", async ({ browser, baseURL }) => {
  const id = crypto.randomUUID();
  const hash = `c${id.replaceAll("-", "")}abcdef0`;
  const short = hash.slice(0, 7);
  const [[project]] = await executeSql(
    `INSERT INTO projects (name, dsn_public_key) VALUES ('Commits ${id}', '${id}') RETURNING id`,
  );
  await executeSql(
    `INSERT INTO releases (id, project_id, version, created_at)
     VALUES ('${id}', ${project}, '${hash}', datetime('now', '-2 days')),
            ('${id}-old', ${project}, '1.23.1', datetime('now', '-3 days'))`,
  );
  await executeSql(
    `INSERT INTO repository_connections (project_id, owner, repo, installation_id)
     VALUES (${project}, 'example', 'app', '1')`,
  );
  await executeSql(
    `INSERT INTO issues (id, project_id, fingerprint, title, level)
     VALUES ('${id}', ${project}, '${id}', 'Commit issue', 'error')`,
  );
  await executeSql(
    `INSERT INTO events (id, issue_id, project_id, sdk_event_id, release, payload)
     VALUES ('${id}', '${id}', ${project}, '${id}', '${hash}', '{}')`,
  );
  await executeSql(
    `INSERT INTO transactions (id, project_id, trace_id, sdk_event_id, name, duration_ms,
       start_timestamp, spans_json, started_at, release)
     VALUES ('${id}', ${project}, '${id}', '${id}', 'GET /commit', 10, 0, '[]',
       datetime('now', '-1 hour'), '${hash}')`,
  );

  const token = await mintTestSession({
    sub: "e2e-commits",
    email: "commits@example.com",
    role: "member",
  });
  const context = await browser.newContext();
  await context.addCookies([{ name: "fd_session", value: token, url: baseURL!, sameSite: "Lax" }]);
  const page = await context.newPage();
  await page.addInitScript(
    (selected) => sessionStorage.setItem("flightdeck.selectedProjectId", selected),
    String(project),
  );
  const open = (path: string) => page.goto(`/web-app${path}`);
  const commitLink = page.getByRole("link", { name: short, exact: true });
  const commitUrl = `https://github.com/example/app/commit/${hash}`;

  await open("");
  const tile = page.getByRole("link", { name: /Latest release/ });
  await expect(tile).toContainText(`commit ${short}`);
  await expect(tile).toContainText("First seen 2 days ago");

  await tile.click();
  await expect(page.getByRole("link", { name: "1.23.1", exact: true })).toBeVisible();
  await page.getByRole("link", { name: `commit ${short}` }).click();
  await expect(page.getByRole("heading", { name: `commit ${short}` })).toBeVisible();
  await expect(commitLink).toHaveAttribute("href", commitUrl);

  await open(`/issues/${id}`);
  await expect(page.getByLabel("Issue facts")).toContainText(`commit ${short}`);
  await expect(commitLink).toHaveAttribute("href", commitUrl);

  await open("/traces");
  await page.getByLabel("Release").selectOption({ label: `commit ${short}` });
  await expect(page.getByLabel("Release")).toHaveValue(hash);
  await page.getByRole("row").filter({ hasText: "GET /commit" }).getByRole("link").click();
  await page.getByRole("link", { name: `commit ${short}` }).click();
  await expect(page.getByRole("heading", { name: `commit ${short}` })).toBeVisible();

  await open("/setup");
  await expect(page.getByLabel("Setup code", { exact: true })).toContainText('release: "1.0.0"');
  await context.close();
});
