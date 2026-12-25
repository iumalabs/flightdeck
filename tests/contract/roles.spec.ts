import { expect, test } from "@playwright/test";
import { mintTestSession } from "../e2e/support/session.ts";
import { CONTRACT_TEST_ACTOR, ensureContractTestActor, seedMember } from "./support/seed-actor.ts";

// The session claims "admin" on purpose: only the role in the database counts (issue #191).
async function headersFor(actor: { sub: string; email: string }) {
  return { Cookie: `fd_session=${await mintTestSession({ ...actor, role: "admin" })}` };
}

test.beforeAll(async () => {
  await ensureContractTestActor();
});

test("a member reads everything but cannot change projects, credentials or roles", async ({ request }) => {
  const member = await seedMember();
  const headers = await headersFor(member);
  const api = "/api/internal/v1";

  expect((await (await request.get(`${api}/me`, { headers })).json()).role).toBe("member");
  for (const path of ["/projects", "/issues?project=1", "/projects/1/api-tokens"]) {
    expect((await request.get(`${api}${path}`, { headers })).status(), path).toBe(200);
  }

  const forbidden: ["post" | "put" | "patch" | "delete", string][] = [
    ["post", "/projects"],
    ["post", "/projects/"],
    ["delete", "/projects/1"],
    ["post", "/projects/1/dsn/rotate"],
    ["delete", "/projects/1/dsn/previous"],
    ["post", "/projects/1/source-maps"],
    ["delete", "/projects/1/source-maps/x"],
    ["post", "/projects/1/github/connect"],
    ["delete", "/projects/1/github"],
    ["post", "/projects/1/api-tokens"],
    ["delete", "/projects/1/api-tokens/x"],
    ["post", "/projects/1/log-export/credential"],
    ["delete", "/projects/1/log-export/credential"],
    ["put", "/projects/1/telegram"],
    ["post", "/projects/1/telegram/test"],
    ["delete", "/projects/1/telegram"],
    ["patch", `/members/${member.sub}`],
  ];
  for (const [method, path] of forbidden) {
    const res = await request[method](`${api}${path}`, { headers, data: { role: "admin" } });
    expect(res.status(), `${method} ${path}`).toBe(403);
    expect(await res.text(), `${method} ${path}`).toBe("Admin role required");
  }
  expect((await request.get(`${api}/members`, { headers })).status()).toBe(403);
  expect((await request.get(`${api}/members`)).status()).toBe(403);

  // Day-to-day work stays open to members. 404: past the role check, there is just no such issue.
  const resolve = await request.post(`${api}/issues/none/resolve`, {
    headers,
    data: { mode: "exact" },
  });
  expect(resolve.status()).toBe(404);
});

test("a role change applies to the session already open", async ({ request }) => {
  const member = await seedMember();
  const memberHeaders = await headersFor(member);
  const adminHeaders = await headersFor(CONTRACT_TEST_ACTOR);
  const url = `/api/internal/v1/members/${member.sub}`;

  expect((await request.patch(url, { headers: adminHeaders, data: { role: "owner" } })).status())
    .toBe(400);
  expect((await request.patch(url, { headers: adminHeaders, data: { role: "admin" } })).status())
    .toBe(200);
  expect((await request.get("/api/internal/v1/members", { headers: memberHeaders })).status())
    .toBe(200);
  expect((await request.patch(url, { headers: adminHeaders, data: { role: "member" } })).status())
    .toBe(200);
  expect((await request.get("/api/internal/v1/members", { headers: memberHeaders })).status())
    .toBe(403);
});
