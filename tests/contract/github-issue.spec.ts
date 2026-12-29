import { expect, test } from "@playwright/test";
import { executeSql } from "../support/d1.ts";
import { ensureContractTestActor, seedMember } from "./support/seed-actor.ts";
import { startFakeGithub } from "./support/github.ts";
import { mintTestSession } from "../e2e/support/session.ts";

// Issue #251.
test("a member creates one GitHub issue for an issue of the project", async ({ request }) => {
  await ensureContractTestActor();
  const session = await mintTestSession({ ...await seedMember(), role: "member" });
  const headers = { Cookie: `fd_session=${session}` };
  const id = crypto.randomUUID();
  const [[project], [other]] = await executeSql(
    `INSERT INTO projects (name, dsn_public_key)
     VALUES ('GitHub ${id}', '${id}'), ('Other ${id}', 'other-${id}') RETURNING id`,
  );
  await executeSql(
    `INSERT INTO issues (id, project_id, fingerprint, title, level, event_count)
     VALUES ('${id}', ${project}, '${id}', 'Boom', 'error', 1)`,
  );
  await executeSql(
    `INSERT INTO repository_connections (project_id, owner, repo, installation_id)
     VALUES (${project}, 'example', 'app', '1'), (${other}, 'example', 'app', '1')`,
  );
  const path = `/api/internal/v1/issues/${id}`;
  const data = { repository: "example/app", title: "Boom", body: "It broke" };
  const create = (query: unknown, options: object) =>
    request.post(`${path}/github-issue?project=${query}`, options);

  const github = startFakeGithub();
  try {
    expect((await create(project, { data })).status()).toBe(403);
    expect((await create(other, { headers, data })).status()).toBe(404);
    expect((await create(project, { headers, data: { ...data, title: "" } })).status()).toBe(400);
    expect(github.created).toEqual([]);

    const response = await create(project, { headers, data });
    expect(response.status()).toBe(201);
    const link = { number: 41, url: "https://github.com/example/app/issues/41" };
    expect(await response.json()).toEqual(link);
    expect(github.created).toEqual([data]);

    expect((await create(project, { headers, data })).status()).toBe(409);
    expect(github.created).toHaveLength(1);
    const detail = await (await request.get(`${path}?project=${project}`, { headers })).json();
    expect(detail.githubIssue).toEqual(link);
  } finally {
    await github.stop();
  }
});
