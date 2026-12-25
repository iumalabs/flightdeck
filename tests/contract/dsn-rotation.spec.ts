import { expect, test } from "@playwright/test";
import { mintTestSession } from "../e2e/support/session.ts";
import { CONTRACT_TEST_ACTOR, ensureContractTestActor } from "./support/seed-actor.ts";

test("a DSN is replaced without a gap, and the old key is rejected once revoked (issue #192)", async ({ request }) => {
  await ensureContractTestActor();
  const token = await mintTestSession({ ...CONTRACT_TEST_ACTOR, role: "member" });
  const headers = { Cookie: `fd_session=${token}` };
  const api = "/api/internal/v1/projects";

  const created = await request.post(api, {
    headers,
    data: { name: `dsn-${crypto.randomUUID().slice(0, 8)}` },
  });
  const project = await created.json() as { id: string; dsn: string };
  const url = `${api}/${project.id}/dsn`;
  const keyOf = (dsn: string) => new URL(dsn).username;
  const ingest = async (key: string) => {
    const event = JSON.stringify({ event_id: crypto.randomUUID(), message: "hello" });
    const res = await request.post(`/api/${project.id}/envelope/?sentry_key=${key}`, {
      data: `{}\n{"type":"event"}\n${event}`,
    });
    return res.status();
  };
  const listed = async () => {
    const { projects } = await (await request.get(api, { headers })).json() as {
      projects: { id: string; dsn: string; dsnRotating: boolean }[];
    };
    return projects.find((candidate) => candidate.id === project.id);
  };

  const oldKey = keyOf(project.dsn);
  expect(await ingest(oldKey)).toBe(200);
  expect((await request.delete(`${url}/previous`, { headers })).status()).toBe(404);

  const rotated = await request.post(`${url}/rotate`, { headers });
  expect(rotated.status()).toBe(200);
  const { dsn } = await rotated.json() as { dsn: string };
  expect(keyOf(dsn)).toMatch(/^[0-9a-f]{32}$/);
  expect(keyOf(dsn)).not.toBe(oldKey);
  expect(await listed()).toMatchObject({ dsn, dsnRotating: true });
  expect(await ingest(keyOf(dsn))).toBe(200);
  expect(await ingest(oldKey)).toBe(200);

  // A second replacement would silently cut off apps still on the first key.
  expect((await request.post(`${url}/rotate`, { headers })).status()).toBe(409);

  expect((await request.delete(`${url}/previous`, { headers })).status()).toBe(204);
  expect(await ingest(oldKey)).toBe(403);
  expect(await ingest(keyOf(dsn))).toBe(200);
  expect(await listed()).toMatchObject({ dsn, dsnRotating: false });

  expect((await request.post(`${api}/999999/dsn/rotate`, { headers })).status()).toBe(409);
  expect((await request.post(`${url}/rotate`)).status()).toBe(403);
});
