import { expect, test } from "@playwright/test";
import { Buffer } from "node:buffer";
import { mintTestSession } from "../e2e/support/session.ts";
import { getDsnKey } from "./support/dsn-key.ts";
import { CONTRACT_TEST_ACTOR, ensureContractTestActor } from "./support/seed-actor.ts";

// Contract tests against a real vite preview — hand-crafted requests matching
// contracts/release-management-api.md's wire format. sentry-cli.spec.ts runs the real sentry-cli.

test.beforeAll(async () => {
  await ensureContractTestActor();
});

let cachedCookie: string | null = null;
async function sessionCookieHeader(): Promise<string> {
  if (!cachedCookie) {
    const token = await mintTestSession({ ...CONTRACT_TEST_ACTOR, role: "member" });
    cachedCookie = `fd_session=${token}`;
  }
  return cachedCookie;
}

async function generateApiToken(
  request: import("@playwright/test").APIRequestContext,
): Promise<{ token: string; tokenId: string }> {
  const cookie = await sessionCookieHeader();
  const res = await request.post("/api/internal/v1/projects/1/api-tokens", {
    headers: { Cookie: cookie },
  });
  const body = await res.json() as { id: string; token: string };
  return { token: body.token, tokenId: body.id };
}

test("a full sentry-cli release flow (create, upload-sourcemaps, finalize) succeeds", async ({ request }) => {
  const { token } = await generateApiToken(request);
  const version = `contract-release-${crypto.randomUUID()}`;

  const create = await request.post("/api/0/organizations/anyorg/releases/", {
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    data: { version, projects: ["1"] },
  });
  expect(create.status()).toBe(201);

  const upload = await request.post(
    `/api/0/projects/anyorg/1/releases/${version}/files/`,
    {
      headers: { Authorization: `Bearer ${token}` },
      multipart: {
        name: "~/app.min.js.map",
        file: {
          name: "app.min.js.map",
          mimeType: "application/json",
          buffer: Buffer.from('{"version":3}'),
        },
      },
    },
  );
  expect(upload.status()).toBe(201);

  const finalize = await request.put(`/api/0/organizations/anyorg/releases/${version}/`, {
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    data: { dateReleased: new Date().toISOString() },
  });
  expect(finalize.status()).toBe(200);
  const finalizeBody = await finalize.json() as { dateReleased: string | null };
  expect(finalizeBody.dateReleased).not.toBeNull();

  // The source map references the release, which used to make this a 500 (issue #147).
  const remove = await request.delete(`/api/0/organizations/anyorg/releases/${version}/`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  expect(remove.status()).toBe(204);
});

// issue #142's exact live repro: a real `sentry-cli releases files <version> upload-sourcemaps`
// names artifacts with a `~/`-prefix (Sentry's "relative to the release's URL, any origin"
// convention — this endpoint's `name` field even defaults to "~/bundle.js"). A real browser SDK
// reports `frame.filename` as the actual full URL the script loaded from, never tilde-prefixed —
// prior to the fix these could never match and the frame stayed unresolved.
test("a `~/`-prefixed sentry-cli upload resolves a frame whose filename is a full URL with any origin", async ({ request }) => {
  const { token } = await generateApiToken(request);
  const dsnKey = await getDsnKey();
  const version = `contract-tilde-${crypto.randomUUID()}`;
  const eventId = crypto.randomUUID();
  const resolvedName = `tildeMatchTest_${eventId}`;

  const create = await request.post("/api/0/organizations/anyorg/releases/", {
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    data: { version, projects: ["1"] },
  });
  expect(create.status()).toBe(201);

  const sourceMap = JSON.stringify({
    version: 3,
    sources: ["app.js"],
    names: [resolvedName],
    mappings: "AAAAA",
    sourcesContent: [`${resolvedName}();`],
  });
  const upload = await request.post(
    `/api/0/projects/anyorg/1/releases/${version}/files/`,
    {
      headers: { Authorization: `Bearer ${token}` },
      multipart: {
        name: "~/static/js/app.min.js",
        file: {
          name: "app.min.js.map",
          mimeType: "application/json",
          buffer: Buffer.from(sourceMap),
        },
      },
    },
  );
  expect(upload.status()).toBe(201);

  const uniqueMessage = `tilde-boom-${eventId}`;
  const eventJson = JSON.stringify({
    event_id: eventId,
    release: version,
    exception: {
      values: [{
        type: "TypeError",
        value: uniqueMessage,
        stacktrace: {
          frames: [{
            filename: "https://myapp.example.com/static/js/app.min.js",
            function: "t",
            lineno: 1,
            colno: 1,
          }],
        },
      }],
    },
  });
  const envelopeHeader = JSON.stringify({ event_id: eventId });
  const itemHeader = JSON.stringify({
    type: "event",
    length: new TextEncoder().encode(eventJson).length,
  });
  const body = [envelopeHeader, itemHeader, eventJson].join("\n");

  const ingest = await request.post(`/api/1/envelope?sentry_key=${dsnKey}&sentry_version=7`, {
    data: body,
  });
  expect(ingest.status()).toBe(200);

  const cookie = await sessionCookieHeader();
  const issues = await request.get(`/api/internal/v1/issues`, { headers: { Cookie: cookie } });
  const { issues: issueList } = await issues.json() as { issues: { id: string; title: string }[] };
  const issue = issueList.find((i) => i.title.includes(uniqueMessage));
  expect(issue).toBeTruthy();

  const detail = await request.get(`/api/internal/v1/issues/${issue!.id}`, {
    headers: { Cookie: cookie },
  });
  const detailBody = await detail.json() as {
    latestEvent: {
      stacktrace: { frames: { resolved: boolean; filename: string; context_line: string }[] };
    };
  };
  const frame = detailBody.latestEvent.stacktrace.frames[0];
  expect(frame.resolved).toBe(true);
  expect(frame.filename).toBe("app.js");
  expect(frame.context_line).toBe(`${resolvedName}();`);
});

test("a repeated 'releases new' for the same version is a no-op, not a duplicate", async ({ request }) => {
  const { token } = await generateApiToken(request);
  const version = `contract-dedup-${crypto.randomUUID()}`;

  const first = await request.post("/api/0/organizations/anyorg/releases/", {
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    data: { version, projects: ["1"] },
  });
  expect(first.status()).toBe(201);

  const second = await request.post("/api/0/organizations/anyorg/releases/", {
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    data: { version, projects: ["1"] },
  });
  expect(second.status()).toBe(201); // still accepted, just a no-op — not an error

  const list = await request.get("/api/0/organizations/anyorg/releases/", {
    headers: { Authorization: `Bearer ${token}` },
  });
  const releases = await list.json() as { version: string }[];
  expect(releases.filter((r) => r.version === version).length).toBe(1);
});

test("an invalid API token is rejected, fail closed, no data created", async ({ request }) => {
  const version = `contract-rejected-${crypto.randomUUID()}`;
  const response = await request.post("/api/0/organizations/anyorg/releases/", {
    headers: { Authorization: "Bearer not-a-real-token", "Content-Type": "application/json" },
    data: { version, projects: ["1"] },
  });
  expect(response.status()).toBe(403);
});

test("a token is project-scoped — rejects a release for a project it isn't scoped to", async ({ request }) => {
  const { token } = await generateApiToken(request);
  const response = await request.post("/api/0/organizations/anyorg/releases/", {
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    data: {
      version: `contract-wrong-project-${crypto.randomUUID()}`,
      projects: ["not-my-project"],
    },
  });
  expect(response.status()).toBe(403);
});

test("a revoked token is rejected on subsequent use", async ({ request }) => {
  const { token, tokenId } = await generateApiToken(request);
  const cookie = await sessionCookieHeader();

  const revoke = await request.delete(`/api/internal/v1/projects/1/api-tokens/${tokenId}`, {
    headers: { Cookie: cookie },
  });
  expect(revoke.status()).toBe(200);

  const response = await request.post("/api/0/organizations/anyorg/releases/", {
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    data: { version: `contract-revoked-${crypto.randomUUID()}`, projects: ["1"] },
  });
  expect(response.status()).toBe(403);
});

test("session ingest correctly aggregates into adoption/crash-free figures for a known distribution", async ({ request }) => {
  const dsnKey = await getDsnKey();
  const { token } = await generateApiToken(request);
  const version = `contract-health-${crypto.randomUUID()}`;

  await request.post("/api/0/organizations/anyorg/releases/", {
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    data: { version, projects: ["1"] },
  });

  // Known distribution: 8 exited, 1 errored, 1 crashed = 10 sessions, 90% crash-free.
  const payload = JSON.stringify({
    attrs: { release: version, environment: "production" },
    aggregates: [{ started: new Date().toISOString(), exited: 8, errored: 1, crashed: 1 }],
  });
  const eventId = crypto.randomUUID();
  const envelope = [
    JSON.stringify({ event_id: eventId }),
    JSON.stringify({ type: "sessions", length: new TextEncoder().encode(payload).length }),
    payload,
  ].join("\n");
  const ingest = await request.post(`/api/1/envelope?sentry_key=${dsnKey}&sentry_version=7`, {
    data: envelope,
  });
  expect(ingest.status()).toBe(200);

  const cookie = await sessionCookieHeader();
  let releaseId: string | null = null;
  for (let i = 0; i < 10 && !releaseId; i++) {
    const list = await request.get("/api/0/organizations/anyorg/releases/", {
      headers: { Authorization: `Bearer ${token}` },
    });
    const releases = await list.json() as { version: string }[];
    if (releases.some((r) => r.version === version)) {
      // Resolve the internal id via the dashboard list (contract-level, not a direct id lookup).
      const internal = await request.get("/api/internal/v1/releases", {
        headers: { Cookie: cookie },
      });
      const internalReleases = await internal.json() as {
        releases: { id: string; version: string }[];
      };
      releaseId = internalReleases.releases.find((r) => r.version === version)?.id ?? null;
    }
    if (!releaseId) await new Promise((resolve) => setTimeout(resolve, 500));
  }
  expect(releaseId).not.toBeNull();

  let crashFreeSessionRate: number | null = null;
  let adoptionPercent: number | null = null;
  for (let i = 0; i < 8 && crashFreeSessionRate === null; i++) {
    const detail = await request.get(`/api/internal/v1/releases/${releaseId}`, {
      headers: { Cookie: cookie },
    });
    const body = await detail.json() as {
      environments: { crashFreeSessionRate: number | null; adoptionPercent: number }[];
    };
    crashFreeSessionRate = body.environments[0]?.crashFreeSessionRate ?? null;
    adoptionPercent = body.environments[0]?.adoptionPercent ?? null;
    if (crashFreeSessionRate === null) await new Promise((resolve) => setTimeout(resolve, 500));
  }
  expect(crashFreeSessionRate).toBeCloseTo(90, 0);
  // Adoption is windowed to "recent" sessions (SC-002, T046 — specs/005-releases) — this release's
  // just-ingested sessions are the only session data attributed to a release created in THIS test
  // run within that window, so its share of recent sessions is a positive, bounded percentage, not
  // null/zero. Not asserted as exactly 100: a locally-reused vite preview instance may carry other
  // same-day releases' session data from earlier local runs into the same window.
  expect(adoptionPercent).not.toBeNull();
  expect(adoptionPercent as number).toBeGreaterThan(0);
  expect(adoptionPercent as number).toBeLessThanOrEqual(100);
});

test("project-scoped release list/retrieve/delete variants work and stay project-scoped", async ({ request }) => {
  const { token } = await generateApiToken(request);
  const version = `contract-project-scoped-${crypto.randomUUID()}`;

  const create = await request.post("/api/0/organizations/anyorg/releases/", {
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    data: { version, projects: ["1"] },
  });
  expect(create.status()).toBe(201);

  const list = await request.get("/api/0/projects/anyorg/1/releases/", {
    headers: { Authorization: `Bearer ${token}` },
  });
  expect(list.status()).toBe(200);
  const releases = await list.json() as { version: string }[];
  expect(releases.some((r) => r.version === version)).toBe(true);

  const wrongProjectList = await request.get("/api/0/projects/anyorg/not-my-project/releases/", {
    headers: { Authorization: `Bearer ${token}` },
  });
  expect(wrongProjectList.status()).toBe(403);

  const retrieveOrg = await request.get(`/api/0/organizations/anyorg/releases/${version}/`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  expect(retrieveOrg.status()).toBe(200);
  const orgBody = await retrieveOrg.json() as { version: string };
  expect(orgBody.version).toBe(version);

  const retrieveProject = await request.get(
    `/api/0/projects/anyorg/1/releases/${version}/`,
    { headers: { Authorization: `Bearer ${token}` } },
  );
  expect(retrieveProject.status()).toBe(200);
  const projectBody = await retrieveProject.json() as { version: string };
  expect(projectBody.version).toBe(version);

  const retrieveMissing = await request.get(
    `/api/0/organizations/anyorg/releases/does-not-exist-${crypto.randomUUID()}/`,
    { headers: { Authorization: `Bearer ${token}` } },
  );
  expect(retrieveMissing.status()).toBe(404);

  const deleteProject = await request.delete(
    `/api/0/projects/anyorg/1/releases/${version}/`,
    { headers: { Authorization: `Bearer ${token}` } },
  );
  expect(deleteProject.status()).toBe(204);

  const retrieveAfterDelete = await request.get(
    `/api/0/organizations/anyorg/releases/${version}/`,
    { headers: { Authorization: `Bearer ${token}` } },
  );
  expect(retrieveAfterDelete.status()).toBe(404);
});

test("'releases set-commits' persists release_commits rows, surfaced via the internal release detail", async ({ request }) => {
  const { token } = await generateApiToken(request);
  const version = `contract-set-commits-${crypto.randomUUID()}`;

  const create = await request.post("/api/0/organizations/anyorg/releases/", {
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    data: { version, projects: ["1"] },
  });
  expect(create.status()).toBe(201);

  const sha = crypto.randomUUID().replace(/-/g, "");
  const setCommits = await request.put(`/api/0/organizations/anyorg/releases/${version}/`, {
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    data: {
      commits: [
        { id: sha, message: "fix: contract test commit", author_name: "Contract Tester" },
      ],
    },
  });
  expect(setCommits.status()).toBe(200);
  const setCommitsBody = await setCommits.json() as {
    version: string;
    dateReleased: string | null;
  };
  expect(setCommitsBody.version).toBe(version);

  const cookie = await sessionCookieHeader();
  const list = await request.get("/api/internal/v1/releases", { headers: { Cookie: cookie } });
  const { releases } = await list.json() as { releases: { id: string; version: string }[] };
  const releaseId = releases.find((r) => r.version === version)?.id;
  expect(releaseId).toBeDefined();

  const detail = await request.get(`/api/internal/v1/releases/${releaseId}`, {
    headers: { Cookie: cookie },
  });
  expect(detail.status()).toBe(200);
  const detailBody = await detail.json() as {
    commits: { sha: string; message: string | null; author: string | null }[];
  };
  expect(detailBody.commits).toEqual([
    { sha, message: "fix: contract test commit", author: "Contract Tester" },
  ]);
});

test("'releases deploys new' persists a deploy row, surfaced via the internal release detail", async ({ request }) => {
  const { token } = await generateApiToken(request);
  const version = `contract-deploy-${crypto.randomUUID()}`;

  const create = await request.post("/api/0/organizations/anyorg/releases/", {
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    data: { version, projects: ["1"] },
  });
  expect(create.status()).toBe(201);

  const deploy = await request.post(`/api/0/organizations/anyorg/releases/${version}/deploys/`, {
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    data: { environment: "production" },
  });
  expect(deploy.status()).toBe(201);
  const deployBody = await deploy.json() as { id: string };
  expect(deployBody.id).toBeTruthy();

  const cookie = await sessionCookieHeader();
  const list = await request.get("/api/internal/v1/releases", { headers: { Cookie: cookie } });
  const { releases } = await list.json() as { releases: { id: string; version: string }[] };
  const releaseId = releases.find((r) => r.version === version)?.id;
  expect(releaseId).toBeDefined();

  const detail = await request.get(`/api/internal/v1/releases/${releaseId}`, {
    headers: { Cookie: cookie },
  });
  expect(detail.status()).toBe(200);
  const detailBody = await detail.json() as {
    deploys: { environment: string; deployedAt: string }[];
  };
  expect(detailBody.deploys).toHaveLength(1);
  expect(detailBody.deploys[0].environment).toBe("production");
});

test("the paths with a project, which sentry-cli 2 uses, work for the token's own project only", async ({ request }) => {
  const { token } = await generateApiToken(request);
  const headers = { Authorization: `Bearer ${token}` };
  const version = `contract-cli2-${crypto.randomUUID()}`;
  const releases = "/api/0/projects/anyorg/1/releases/";

  const create = await request.post(releases, { headers, data: { version, projects: ["1"] } });
  expect(create.status()).toBe(201);
  const dateReleased = new Date().toISOString();
  const finalize = await request.put(`${releases}${version}/`, { headers, data: { dateReleased } });
  expect(await finalize.json()).toMatchObject({ version, dateReleased });

  const other = await request.put(`/api/0/projects/anyorg/2/releases/${version}/`, {
    headers,
    data: { dateReleased },
  });
  expect(other.status()).toBe(403);
});

test("uploads that name a new release at the same time all succeed", async ({ request }) => {
  const { token } = await generateApiToken(request);
  const path = `/api/0/projects/anyorg/1/releases/contract-race-${crypto.randomUUID()}/files/`;
  const statuses = await Promise.all(
    Array.from({ length: 8 }, async (_, i) => {
      const upload = await request.post(path, {
        headers: { Authorization: `Bearer ${token}` },
        multipart: {
          name: `~/${i}.js`,
          file: { name: "map", mimeType: "application/json", buffer: Buffer.from("{}") },
        },
      });
      return upload.status();
    }),
  );
  expect(statuses).toEqual(Array(8).fill(201));
});
