import { type Context, Hono } from "hono";
import { apiTokenAuth } from "../../auth/api-token.ts";
import type { ApiTokenIdentity } from "../../auth/api-token.ts";
import { sessionAuth } from "../../auth/session.ts";
import type { SessionIdentity } from "../../auth/session.ts";
import { generateRawToken, hashToken } from "../../auth/api-token.ts";
import { resolveOrCreateRelease } from "../ingest/release-lookup.ts";
import { computeCrashFreeRate } from "../ingest/release-health.ts";
import {
  commitsToRows,
  isProjectAuthorized,
  isProjectSlugAuthorized,
  parseAssembleRequest,
  toIsoDate,
} from "./request-shape.ts";
import {
  CHUNK_SIZE,
  CHUNKS_PER_REQUEST,
  findMissingChunks,
  hexDigest,
  joinChunks,
  MAX_CHUNKS,
  MAX_REQUEST_BYTES,
  storeChunk,
} from "./chunks.ts";
import { BundleError, MAX_SOURCE_MAP_BYTES, readSourceMaps } from "./source-bundle.ts";
import { storeSourceMaps } from "./source-maps.ts";
import { resolveRequestedProject } from "../projects/resolve.ts";
import { repositoryUrl } from "./commit-name.ts";

interface Env {
  DB: D1Database;
  SOURCE_MAPS: R2Bucket;
  API_TOKEN_PEPPER: string;
}

// ============================================================================
// sentry-cli-compatible surface (contracts/release-management-api.md) —
// apiTokenAuth-gated, `{org_slug}` accepted but never validated (research.md §3).
// ============================================================================

interface CliEnv {
  Bindings: Env;
  Variables: { apiToken: ApiTokenIdentity };
}

export const releasesCliRoutes = new Hono<CliEnv>();

releasesCliRoutes.use("*", apiTokenAuth);

const R2_DELETE_LIMIT = 1_000;

interface CreateReleaseBody {
  version?: string;
  projects?: (string | number)[];
  ref?: string;
  url?: string;
  dateReleased?: string;
}

// `sentry-cli releases new <version>`. Version 2 of sentry-cli uses the path with the project.
releasesCliRoutes.post("/organizations/:orgSlug/releases/", createRelease);
releasesCliRoutes.post("/projects/:orgSlug/:projectSlug/releases/", createRelease);

async function createRelease(c: Context<CliEnv>) {
  const body = await c.req.json().catch(() => null) as CreateReleaseBody | null;
  if (!body || typeof body.version !== "string" || !Array.isArray(body.projects)) {
    return c.text("Bad Request", 400);
  }

  const apiToken = c.get("apiToken");
  // A token is project-scoped (research.md §4) — reject if none of the requested projects match.
  if (!isProjectAuthorized(apiToken.projectId, body.projects)) {
    return c.text("Forbidden", 403);
  }

  const release = await resolveOrCreateRelease(c.env.DB, apiToken.projectId, body.version);
  if (body.ref || body.url || body.dateReleased) {
    await c.env.DB
      .prepare(
        `UPDATE releases SET ref = COALESCE(?2, ref), url = COALESCE(?3, url), date_released = COALESCE(?4, date_released) WHERE id = ?1`,
      )
      .bind(release.id, body.ref ?? null, body.url ?? null, body.dateReleased ?? null)
      .run();
  }

  await c.env.DB
    .prepare(`INSERT INTO audit_log (id, actor_sub, action, after_json) VALUES (?1, ?2, ?3, ?4)`)
    .bind(
      crypto.randomUUID(),
      apiToken.createdBy,
      "release.create",
      JSON.stringify({ projectId: apiToken.projectId, version: body.version }),
    )
    .run();

  return c.json(await getReleaseForProject(c.env.DB, apiToken.projectId, body.version), 201);
}

interface UpdateReleaseBody {
  ref?: string;
  url?: string;
  dateReleased?: string;
  commits?: { id?: string; message?: string; author_name?: string }[];
}

// `sentry-cli releases finalize <version>` (sets dateReleased) AND
// `sentry-cli releases set-commits` (sends a `commits` array) — confirmed to be the SAME real
// Sentry endpoint (`PUT .../releases/{version}/`), not two separate ones (research.md §1's
// original framing assumed set-commits needed a server-side GitHub lookup via Module 2's App
// infrastructure; the CONFIRMED endpoint shape instead has the client send commit data directly
// in this same request body, which is simpler and needs no GitHub API call at all — a correction
// made during implementation, see research.md).
releasesCliRoutes.put("/organizations/:orgSlug/releases/:version/", updateRelease);
releasesCliRoutes.put("/projects/:orgSlug/:projectSlug/releases/:version/", updateRelease);

async function updateRelease(c: Context<CliEnv>) {
  const version = c.req.param("version")!;
  const apiToken = c.get("apiToken");
  const projectSlug = c.req.param("projectSlug");
  if (projectSlug && !isProjectSlugAuthorized(apiToken.projectId, projectSlug)) {
    return c.text("Forbidden", 403);
  }
  const body = await c.req.json().catch(() => null) as UpdateReleaseBody | null;
  if (!body) return c.text("Bad Request", 400);

  const release = await resolveOrCreateRelease(c.env.DB, apiToken.projectId, version);
  await c.env.DB
    .prepare(
      `UPDATE releases SET ref = COALESCE(?2, ref), url = COALESCE(?3, url), date_released = COALESCE(?4, date_released)
       WHERE id = ?1`,
    )
    .bind(release.id, body.ref ?? null, body.url ?? null, body.dateReleased ?? null)
    .run();

  if (Array.isArray(body.commits) && body.commits.length > 0) {
    const rows = commitsToRows(body.commits);
    if (rows.length > 0) {
      await c.env.DB.batch(
        rows.map((row) =>
          c.env.DB.prepare(
            `INSERT INTO release_commits (id, release_id, sha, message, author) VALUES (?1, ?2, ?3, ?4, ?5)`,
          ).bind(crypto.randomUUID(), release.id, row.sha, row.message, row.author)
        ),
      );
    }
  }

  await c.env.DB
    .prepare(`INSERT INTO audit_log (id, actor_sub, action, after_json) VALUES (?1, ?2, ?3, ?4)`)
    .bind(
      crypto.randomUUID(),
      apiToken.createdBy,
      "release.update",
      JSON.stringify({
        projectId: apiToken.projectId,
        version,
        dateReleased: body.dateReleased ?? null,
      }),
    )
    .run();

  // The release's ACTUAL current state after this update (found live: echoing only what THIS
  // request's body carried was misleading — a set-commits call with no dateReleased of its own
  // would otherwise report dateReleased: null even for an already-finalized release, when the
  // stored value was untouched by COALESCE).
  return c.json(await getReleaseForProject(c.env.DB, apiToken.projectId, version), 200);
}

// One source map in one request, for builds that do not use sentry-cli. `name` is the JavaScript
// file that the map belongs to.
releasesCliRoutes.post(
  "/projects/:orgSlug/:projectSlug/releases/:version/files/",
  async (c) => {
    const projectSlug = c.req.param("projectSlug");
    const version = c.req.param("version");
    const apiToken = c.get("apiToken");
    if (projectSlug !== apiToken.projectId) {
      return c.text("Forbidden", 403);
    }

    const body = await c.req.parseBody();
    const file = body["file"];
    const name = typeof body["name"] === "string" ? body["name"] as string : "~/bundle.js";
    if (!(file instanceof File)) {
      return c.text("Bad Request", 400);
    }
    if (file.size > MAX_SOURCE_MAP_BYTES) {
      return c.text("Payload Too Large", 413);
    }

    const release = await resolveOrCreateRelease(c.env.DB, apiToken.projectId, version);
    const contents = new Uint8Array(await file.arrayBuffer());
    const [id] = await storeSourceMaps(
      c.env,
      {
        projectId: apiToken.projectId,
        release: { id: release.id, version },
        actorSub: apiToken.createdBy,
      },
      [{ name, read: () => contents }],
    );

    return c.json({ id }, 201);
  },
);

// ---- `sentry-cli sourcemaps upload` (issue #232) ----
// 1. GET chunk-upload: how to split the bundle. 2. POST assemble: which chunks are missing.
// 3. POST chunk-upload: those chunks. 4. POST assemble again: the bundle is read and stored.

releasesCliRoutes.get("/organizations/:orgSlug/chunk-upload/", (c) =>
  c.json({
    url: new URL(c.req.path, c.req.url).href,
    chunkSize: CHUNK_SIZE,
    chunksPerRequest: CHUNKS_PER_REQUEST,
    maxRequestSize: MAX_REQUEST_BYTES,
    maxFileSize: CHUNK_SIZE * MAX_CHUNKS,
    concurrency: 2,
    hashAlgorithm: "sha1",
    compression: [],
    // sentry-cli 2 sends a bundle only when "release_files" is here too.
    accept: ["release_files", "artifact_bundles", "artifact_bundles_v2"],
  }));

releasesCliRoutes.post("/organizations/:orgSlug/chunk-upload/", async (c) => {
  // Some room for the multipart headers.
  if (Number(c.req.header("Content-Length") ?? 0) > MAX_REQUEST_BYTES + 100_000) {
    return c.json({ detail: "Payload Too Large" }, 413);
  }
  const { file: files = [] } = await c.req.parseBody({ all: true }).catch(() => ({})) as {
    file?: File | string | (File | string)[];
  };
  const chunks = [files].flat();
  if (chunks.length === 0 || chunks.length > CHUNKS_PER_REQUEST) {
    return c.json({ detail: `Send 1 to ${CHUNKS_PER_REQUEST} chunks` }, 400);
  }
  for (const chunk of chunks) {
    if (!(chunk instanceof File) || chunk.size > CHUNK_SIZE) {
      return c.json({ detail: "Invalid chunk" }, 400);
    }
    const data = await chunk.arrayBuffer();
    if (await hexDigest("SHA-1", data) !== chunk.name) {
      return c.json({ detail: "Chunk checksum mismatch" }, 400);
    }
    await storeChunk(c.env.SOURCE_MAPS, c.get("apiToken").projectId, chunk.name, data);
  }
  return c.body(null, 200);
});

releasesCliRoutes.post("/organizations/:orgSlug/artifactbundle/assemble/", async (c) => {
  const apiToken = c.get("apiToken");
  const body = parseAssembleRequest(await c.req.json().catch(() => null));
  if (!body) return c.json({ detail: "Bad Request" }, 400);
  if (!isProjectAuthorized(apiToken.projectId, body.projects)) {
    return c.json({ detail: "The token belongs to another project" }, 403);
  }

  const failed = (detail: string) => c.json({ state: "error", missingChunks: [], detail });
  if (body.chunks.length > MAX_CHUNKS) {
    return failed(
      `The upload is larger than ${MAX_CHUNKS * CHUNK_SIZE / 1024 / 1024} MB. Split it up.`,
    );
  }

  const missingChunks = await findMissingChunks(
    c.env.SOURCE_MAPS,
    apiToken.projectId,
    body.chunks,
  );
  if (missingChunks.length > 0) return c.json({ state: "not_found", missingChunks, detail: null });

  const bundle = await joinChunks(
    c.env.SOURCE_MAPS,
    apiToken.projectId,
    body.chunks,
    body.checksum,
  );
  if (!bundle) return failed("The uploaded chunks do not form the announced file. Try again.");

  try {
    const { version } = body;
    // Without a release only a debug id can find a map. `sourcemaps inject` leaves some files
    // without one, such as the maps of CSS files.
    const maps = readSourceMaps(bundle).filter((map) => version || map.debugId);
    if (maps.length === 0) {
      return failed(
        "The source maps have no debug ids. Run `sentry-cli sourcemaps inject` before the upload, " +
          "or name the release with --release",
      );
    }
    const release = version
      ? { id: (await resolveOrCreateRelease(c.env.DB, apiToken.projectId, version)).id, version }
      : null;
    await storeSourceMaps(
      c.env,
      {
        projectId: apiToken.projectId,
        release,
        actorSub: apiToken.createdBy,
      },
      maps,
    );
  } catch (error) {
    if (error instanceof BundleError) return failed(error.message);
    throw error;
  }
  return c.json({ state: "ok", missingChunks: [], detail: null });
});

interface DeployBody {
  environment?: string;
  name?: string;
  url?: string;
  dateStarted?: string;
  dateFinished?: string;
}

// `sentry-cli deploys new --release <v> -e <env>`.
releasesCliRoutes.post("/organizations/:orgSlug/releases/:version/deploys/", async (c) => {
  const version = c.req.param("version");
  const apiToken = c.get("apiToken");
  const body = await c.req.json().catch(() => null) as DeployBody | null;
  if (!body || typeof body.environment !== "string") {
    return c.text("Bad Request", 400);
  }

  const release = await resolveOrCreateRelease(c.env.DB, apiToken.projectId, version);
  const id = crypto.randomUUID();
  await c.env.DB
    .prepare(`INSERT INTO deploys (id, release_id, environment) VALUES (?1, ?2, ?3)`)
    .bind(id, release.id, body.environment)
    .run();

  await c.env.DB
    .prepare(`INSERT INTO audit_log (id, actor_sub, action, after_json) VALUES (?1, ?2, ?3, ?4)`)
    .bind(
      crypto.randomUUID(),
      apiToken.createdBy,
      "release.deploy",
      JSON.stringify({ projectId: apiToken.projectId, version, environment: body.environment }),
    )
    .run();

  return c.json({
    id,
    environment: body.environment,
    name: body.name ?? null,
    url: body.url ?? null,
    dateStarted: body.dateStarted ?? null,
    dateFinished: body.dateFinished ?? null,
  }, 201);
});

// `sentry-cli deploys list --release <v>`.
releasesCliRoutes.get("/organizations/:orgSlug/releases/:version/deploys/", async (c) => {
  const { results } = await c.env.DB
    .prepare(
      `SELECT d.id, d.environment, d.deployed_at FROM deploys d
       JOIN releases r ON r.id = d.release_id
       WHERE r.project_id = ?1 AND r.version = ?2 ORDER BY d.deployed_at DESC`,
    )
    .bind(c.get("apiToken").projectId, c.req.param("version"))
    .all<{ id: string; environment: string; deployed_at: string }>();
  return c.json(results.map((deploy) => ({
    id: deploy.id,
    environment: deploy.environment,
    name: null,
    url: null,
    dateStarted: null,
    dateFinished: toIsoDate(deploy.deployed_at),
  })));
});

interface ReleaseListRow {
  id: string;
  version: string;
  date_released: string | null;
  created_at: string;
}

interface CliReleaseView {
  version: string;
  dateReleased: string | null;
  dateCreated: string;
}

function toCliReleaseView(row: ReleaseListRow): CliReleaseView {
  return {
    version: row.version,
    dateReleased: row.date_released && toIsoDate(row.date_released),
    dateCreated: toIsoDate(row.created_at),
  };
}

// Shared query helpers backing both the org-scoped (`/organizations/{org_slug}/releases/...`) and
// project-scoped (`/projects/{org_slug}/{project_slug}/releases/...`) path variants (T045,
// research.md §1/§3) — every variant ultimately scopes by `apiToken.projectId`, since a token is
// project-scoped regardless of which path shape a given sentry-cli subcommand happens to use.

// `sentry-cli releases list`.
async function listReleasesForProject(
  db: D1Database,
  projectId: string,
): Promise<CliReleaseView[]> {
  const { results } = await db
    .prepare(
      `SELECT id, version, date_released, created_at FROM releases WHERE project_id = ?1 ORDER BY created_at DESC`,
    )
    .bind(projectId)
    .all<ReleaseListRow>();
  return (results ?? []).map(toCliReleaseView);
}

// `sentry-cli releases list` (single-release retrieve, e.g. via `propose-version`/direct lookup).
async function getReleaseForProject(
  db: D1Database,
  projectId: string,
  version: string,
): Promise<CliReleaseView | null> {
  const row = await db
    .prepare(
      `SELECT id, version, date_released, created_at FROM releases WHERE project_id = ?1 AND version = ?2`,
    )
    .bind(projectId, version)
    .first<ReleaseListRow>();
  return row ? toCliReleaseView(row) : null;
}

// `sentry-cli releases delete <version>`. Everything that references the release goes with it, in
// one batch: D1 enforces foreign keys (issue #147). Issues resolved in it stay resolved, but no
// longer wait for a later release before they can reopen.
export async function deleteReleaseForProject(
  db: D1Database,
  sourceMaps: R2Bucket,
  projectId: string,
  version: string,
  actorSub: string,
): Promise<void> {
  const release = await db
    .prepare(`SELECT id FROM releases WHERE project_id = ?1 AND version = ?2`)
    .bind(projectId, version)
    .first<{ id: string }>();

  if (release) {
    const { results: maps } = await db
      .prepare(`SELECT DISTINCT r2_object_key FROM source_maps WHERE release_id = ?1`)
      .bind(release.id)
      .all<{ r2_object_key: string }>();

    await db.batch(
      [
        `UPDATE issues SET resolved_release_id = NULL, resolved_mode = NULL
         WHERE resolved_release_id = ?1`,
        `DELETE FROM source_maps WHERE release_id = ?1`,
        `DELETE FROM release_health WHERE release_id = ?1`,
        `DELETE FROM release_health_users WHERE release_id = ?1`,
        `DELETE FROM release_commits WHERE release_id = ?1`,
        `DELETE FROM deploys WHERE release_id = ?1`,
        `DELETE FROM releases WHERE id = ?1`,
      ].map((sql) => db.prepare(sql).bind(release.id)),
    );

    // Object keys contain the project and version, so no other release uses them.
    const keys = (maps ?? []).map((map) => map.r2_object_key);
    for (let i = 0; i < keys.length; i += R2_DELETE_LIMIT) {
      await sourceMaps.delete(keys.slice(i, i + R2_DELETE_LIMIT));
    }

    await db
      .prepare(`INSERT INTO audit_log (id, actor_sub, action, before_json) VALUES (?1, ?2, ?3, ?4)`)
      .bind(
        crypto.randomUUID(),
        actorSub,
        "release.delete",
        JSON.stringify({ projectId, version }),
      )
      .run();
  }
}

// ---- org-scoped variants (`/organizations/{org_slug}/releases/...`) ----

releasesCliRoutes.get("/organizations/:orgSlug/releases/", async (c) => {
  const apiToken = c.get("apiToken");
  const releases = await listReleasesForProject(c.env.DB, apiToken.projectId);
  return c.json(releases);
});

// Org-scoped single-release retrieve (T045, research.md §1's confirmed list/retrieve/delete
// coverage) — `GET /api/0/organizations/{org_slug}/releases/{version}/`.
releasesCliRoutes.get("/organizations/:orgSlug/releases/:version/", async (c) => {
  const apiToken = c.get("apiToken");
  const version = c.req.param("version");
  const release = await getReleaseForProject(c.env.DB, apiToken.projectId, version);
  if (!release) return c.text("Not Found", 404);
  return c.json(release);
});

releasesCliRoutes.delete("/organizations/:orgSlug/releases/:version/", async (c) => {
  const apiToken = c.get("apiToken");
  const version = c.req.param("version");
  await deleteReleaseForProject(
    c.env.DB,
    c.env.SOURCE_MAPS,
    apiToken.projectId,
    version,
    apiToken.createdBy,
  );
  return c.body(null, 204);
});

// ---- project-scoped variants (`/projects/{org_slug}/{project_slug}/releases/...`, T045) ----
// Every release-file operation (list/retrieve/delete, unlike creation) has a confirmed
// project-scoped path variant (research.md §3) — `{project_slug}` must match the token's own
// project (`isProjectSlugAuthorized`, mirroring the upload-sourcemaps route below).

releasesCliRoutes.get("/projects/:orgSlug/:projectSlug/releases/", async (c) => {
  const apiToken = c.get("apiToken");
  const projectSlug = c.req.param("projectSlug");
  if (!isProjectSlugAuthorized(apiToken.projectId, projectSlug)) {
    return c.text("Forbidden", 403);
  }
  const releases = await listReleasesForProject(c.env.DB, apiToken.projectId);
  return c.json(releases);
});

releasesCliRoutes.get("/projects/:orgSlug/:projectSlug/releases/:version/", async (c) => {
  const apiToken = c.get("apiToken");
  const projectSlug = c.req.param("projectSlug");
  if (!isProjectSlugAuthorized(apiToken.projectId, projectSlug)) {
    return c.text("Forbidden", 403);
  }
  const version = c.req.param("version");
  const release = await getReleaseForProject(c.env.DB, apiToken.projectId, version);
  if (!release) return c.text("Not Found", 404);
  return c.json(release);
});

releasesCliRoutes.delete("/projects/:orgSlug/:projectSlug/releases/:version/", async (c) => {
  const apiToken = c.get("apiToken");
  const projectSlug = c.req.param("projectSlug");
  if (!isProjectSlugAuthorized(apiToken.projectId, projectSlug)) {
    return c.text("Forbidden", 403);
  }
  const version = c.req.param("version");
  await deleteReleaseForProject(
    c.env.DB,
    c.env.SOURCE_MAPS,
    apiToken.projectId,
    version,
    apiToken.createdBy,
  );
  return c.body(null, 204);
});

// ============================================================================
// Dashboard-facing surface (contracts/releases-internal-api.md) — sessionAuth-gated.
// ============================================================================

export const releasesInternalRoutes = new Hono<
  { Bindings: Env; Variables: { identity: SessionIdentity } }
>();

releasesInternalRoutes.use("*", sessionAuth);

// T046 (Phase 8 convergence): "adoption" is defined by spec.md User Story 2 Acceptance Scenario 1
// as a release's "share of RECENT sessions", not a lifetime share — the original implementation
// summed `sessions_total` over every `release_health` row ever written for the project, with no
// time bound at all. No day count is stated anywhere in spec.md/research.md, so this picks one
// explicitly rather than leaving it unbounded: 14 days. Rationale — `release_health` is aggregated
// at daily granularity (data-model.md's `date` column), so a 1-day window would be too sparse for
// low-traffic projects (and unusable for manual/local testing, where "today" may hold the only
// data); this module intentionally introduces no NEW retention window of its own (plan.md's
// Principle IX note — release-health data is small, pre-aggregated, not raw high-volume telemetry),
// so 14 days is chosen as a sensible middle point between the two bounded windows already
// established elsewhere in this codebase for genuinely comparable "how are things going lately"
// figures — logs' 7-day window (specs/004-structured-logs) and traces/uptime's 30-day window
// (specs/003-distributed-tracing, specs/006-uptime-monitoring) — long enough to be stable for a
// normal release cadence, short enough that an old release's lingering trickle of sessions doesn't
// permanently dilute a new release's adoption share.
const ADOPTION_WINDOW_DAYS = 14;

interface HealthRow {
  release_id: string;
  environment: string;
  sessions_total: number;
  sessions_crashed: number;
}

interface UsersRow {
  release_id: string;
  environment: string;
  users_total: number;
  users_crashed: number;
}

async function computeReleaseFigures(
  db: D1Database,
  releaseId: string,
): Promise<{
  perEnvironment: {
    environment: string;
    adoptionPercent: number;
    crashFreeSessionRate: number | null;
    crashFreeUserRate: number | null;
  }[];
  overallAdoption: number | null;
  overallCrashFreeSession: number | null;
  overallCrashFreeUser: number | null;
}> {
  const { results: healthRows } = await db
    .prepare(
      `SELECT release_id, environment, SUM(sessions_total) as sessions_total, SUM(sessions_crashed) as sessions_crashed
       FROM release_health WHERE release_id = ?1 GROUP BY environment`,
    )
    .bind(releaseId)
    .all<HealthRow>();

  const { results: userRows } = await db
    .prepare(
      `SELECT release_id, environment, COUNT(*) as users_total, SUM(crashed) as users_crashed
       FROM release_health_users WHERE release_id = ?1 GROUP BY environment`,
    )
    .bind(releaseId)
    .all<UsersRow>();
  const userMap = new Map((userRows ?? []).map((r) => [r.environment, r]));

  // Adoption is windowed to the last ADOPTION_WINDOW_DAYS days (T046) — a SEPARATE, narrower query
  // from healthRows above, which stays lifetime-scoped for the crash-free rate figures (unaffected
  // by this change; spec.md doesn't describe those as "recent"-windowed).
  const windowStart = `-${ADOPTION_WINDOW_DAYS - 1} days`;
  const { results: recentHealthRows } = await db
    .prepare(
      `SELECT release_id, environment, SUM(sessions_total) as sessions_total, SUM(sessions_crashed) as sessions_crashed
       FROM release_health WHERE release_id = ?1 AND date >= date('now', ?2) GROUP BY environment`,
    )
    .bind(releaseId, windowStart)
    .all<HealthRow>();
  const recentSessionsMap = new Map(
    (recentHealthRows ?? []).map((r) => [r.environment, r.sessions_total]),
  );

  const totalRecentSessionsAllReleases = await db
    .prepare(
      `SELECT SUM(sessions_total) as total FROM release_health
       WHERE project_id = (SELECT project_id FROM releases WHERE id = ?1) AND date >= date('now', ?2)`,
    )
    .bind(releaseId, windowStart)
    .first<{ total: number | null }>();

  const releaseTotalSessions = (healthRows ?? []).reduce((sum, r) => sum + r.sessions_total, 0);
  const releaseRecentSessions = (recentHealthRows ?? []).reduce(
    (sum, r) => sum + r.sessions_total,
    0,
  );
  const overallAdoption = totalRecentSessionsAllReleases?.total
    ? (releaseRecentSessions / totalRecentSessionsAllReleases.total) * 100
    : null;

  const overallCrashed = (healthRows ?? []).reduce((sum, r) => sum + r.sessions_crashed, 0);
  const overallCrashFreeSession = computeCrashFreeRate(releaseTotalSessions, overallCrashed);
  const totalUsers = [...userMap.values()].reduce((sum, r) => sum + r.users_total, 0);
  const crashedUsers = [...userMap.values()].reduce((sum, r) => sum + (r.users_crashed ?? 0), 0);
  const overallCrashFreeUser = computeCrashFreeRate(totalUsers, crashedUsers);

  const perEnvironment = (healthRows ?? []).map((row) => {
    const users = userMap.get(row.environment);
    return {
      environment: row.environment,
      adoptionPercent: totalRecentSessionsAllReleases?.total
        ? ((recentSessionsMap.get(row.environment) ?? 0) / totalRecentSessionsAllReleases.total) *
          100
        : 0,
      crashFreeSessionRate: computeCrashFreeRate(row.sessions_total, row.sessions_crashed),
      crashFreeUserRate: users
        ? computeCrashFreeRate(users.users_total, users.users_crashed ?? 0)
        : null,
    };
  });

  return { perEnvironment, overallAdoption, overallCrashFreeSession, overallCrashFreeUser };
}

interface ReleaseRow2 {
  id: string;
  version: string;
  created_at: string;
  date_released: string | null;
}

releasesInternalRoutes.get("/", async (c) => {
  const project = await resolveRequestedProject(c.env.DB, c.req.query("project") ?? null);
  if (!project) return c.json({ releases: [] });

  const { results } = await c.env.DB
    .prepare(
      `SELECT id, version, created_at, date_released FROM releases WHERE project_id = ?1 ORDER BY created_at DESC`,
    )
    .bind(project.id)
    .all<ReleaseRow2>();

  const releases = await Promise.all(
    (results ?? []).map(async (row) => {
      const figures = await computeReleaseFigures(c.env.DB, row.id);
      const deployCount = await c.env.DB
        .prepare(`SELECT COUNT(*) as count FROM deploys WHERE release_id = ?1`)
        .bind(row.id)
        .first<{ count: number }>();
      return {
        id: row.id,
        version: row.version,
        firstSeen: row.created_at,
        dateReleased: row.date_released,
        adoptionPercent: figures.overallAdoption,
        crashFreeSessionRate: figures.overallCrashFreeSession,
        crashFreeUserRate: figures.overallCrashFreeUser,
        deployCount: deployCount?.count ?? 0,
      };
    }),
  );

  return c.json({ releases });
});

interface CommitRow {
  sha: string;
  message: string | null;
  author: string | null;
}
interface DeployRow {
  environment: string;
  deployed_at: string;
}
interface RegressedIssueRow {
  id: string;
  title: string;
}

releasesInternalRoutes.get("/:id", async (c) => {
  const id = c.req.param("id");
  const project = await resolveRequestedProject(c.env.DB, c.req.query("project") ?? null);
  if (!project) return c.text("Not Found", 404);

  const release = await c.env.DB
    .prepare(
      `SELECT id, version, created_at, date_released FROM releases WHERE id = ?1 AND project_id = ?2`,
    )
    .bind(id, project.id)
    .first<ReleaseRow2>();
  if (!release) return c.text("Not Found", 404);

  const figures = await computeReleaseFigures(c.env.DB, id);
  const { results: commits } = await c.env.DB
    .prepare(`SELECT sha, message, author FROM release_commits WHERE release_id = ?1`)
    .bind(id)
    .all<CommitRow>();
  const { results: deploys } = await c.env.DB
    .prepare(
      `SELECT environment, deployed_at FROM deploys WHERE release_id = ?1 ORDER BY deployed_at DESC`,
    )
    .bind(id)
    .all<DeployRow>();
  const { results: regressedIssues } = await c.env.DB
    .prepare(
      `SELECT id, title FROM issues WHERE resolved_release_id = ?1 AND status = 'unresolved'`,
    )
    .bind(id)
    .all<RegressedIssueRow>();

  return c.json({
    id: release.id,
    version: release.version,
    firstSeen: release.created_at,
    repositoryUrl: await repositoryUrl(c.env.DB, project.id),
    dateReleased: release.date_released,
    environments: figures.perEnvironment,
    commits: (commits ?? []).map((r) => ({ sha: r.sha, message: r.message, author: r.author })),
    deploys: (deploys ?? []).map((r) => ({
      environment: r.environment,
      deployedAt: r.deployed_at,
    })),
    regressedIssues: (regressedIssues ?? []).map((r) => ({ issueId: r.id, title: r.title })),
  });
});

// ============================================================================
// API token management (contracts/releases-internal-api.md) — sessionAuth-gated, mounted under
// /api/internal/projects as a sibling to Module 2's projectsRoutes/githubRoutes.
// ============================================================================

export const apiTokensRoutes = new Hono<
  { Bindings: Env; Variables: { identity: SessionIdentity } }
>();

apiTokensRoutes.use("*", sessionAuth);

// Active tokens only, and never the secret or its hash: enough to tell them apart and revoke one.
apiTokensRoutes.get("/:id/api-tokens", async (c) => {
  const { results } = await c.env.DB
    .prepare(
      `SELECT t.id, t.created_at, u.email FROM api_tokens t
       LEFT JOIN users u ON u.sub = t.created_by
       WHERE t.project_id = ?1 AND t.revoked_at IS NULL
       ORDER BY t.created_at DESC`,
    )
    .bind(c.req.param("id"))
    .all<{ id: string; created_at: string; email: string | null }>();
  return c.json((results ?? []).map((row) => ({
    id: row.id,
    createdAt: row.created_at,
    createdBy: row.email,
  })));
});

apiTokensRoutes.post("/:id/api-tokens", async (c) => {
  const projectId = c.req.param("id");
  const identity = c.get("identity");
  const rawToken = generateRawToken();
  const tokenHash = await hashToken(rawToken, c.env.API_TOKEN_PEPPER);
  const id = crypto.randomUUID();

  await c.env.DB
    .prepare(
      `INSERT INTO api_tokens (id, project_id, token_hash, created_by) VALUES (?1, ?2, ?3, ?4)`,
    )
    .bind(id, projectId, tokenHash, identity.sub)
    .run();

  await c.env.DB
    .prepare(`INSERT INTO audit_log (id, actor_sub, action, after_json) VALUES (?1, ?2, ?3, ?4)`)
    .bind(
      crypto.randomUUID(),
      identity.sub,
      "api_token.generate",
      JSON.stringify({ projectId, tokenId: id }),
    )
    .run();

  return c.json({ id, token: rawToken }, 201);
});

apiTokensRoutes.delete("/:id/api-tokens/:tokenId", async (c) => {
  const projectId = c.req.param("id");
  const tokenId = c.req.param("tokenId");
  const identity = c.get("identity");

  await c.env.DB
    .prepare(
      `UPDATE api_tokens SET revoked_at = datetime('now') WHERE id = ?1 AND project_id = ?2 AND revoked_at IS NULL`,
    )
    .bind(tokenId, projectId)
    .run();

  await c.env.DB
    .prepare(`INSERT INTO audit_log (id, actor_sub, action, before_json) VALUES (?1, ?2, ?3, ?4)`)
    .bind(crypto.randomUUID(), identity.sub, "api_token.revoke", JSON.stringify({ tokenId }))
    .run();

  return c.body(null, 200);
});
