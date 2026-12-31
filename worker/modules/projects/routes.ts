import { Hono } from "hono";
import { sessionAuth } from "../../auth/session.ts";
import type { SessionIdentity } from "../../auth/session.ts";
import { isNumericProjectId } from "../ingest/dsn-auth.ts";
import { seedDefaultUptimeChecks } from "./default-checks.ts";
import type { SeededDefaultChecks } from "./default-checks.ts";
import { deleteProject } from "./delete.ts";
import { revokePreviousDsnKey, rotateDsnKey } from "./dsn.ts";
import { deleteSourceMapUpload, listSourceMapUploads } from "../releases/stored-maps.ts";
import type { DeleteProjectEnv } from "./delete.ts";

export const projectsRoutes = new Hono<
  { Bindings: DeleteProjectEnv; Variables: { identity: SessionIdentity } }
>();

projectsRoutes.use("*", sessionAuth);

interface CreateProjectBody {
  name?: string;
  baseUrl?: string;
}

// issue #72 — `baseUrl` is optional; when it's a non-empty string it must be a well-formed
// absolute http(s) URL (rejected with 400 otherwise, same "clean 400 on malformed input" shape
// this module already uses for `name`). Returns the trimmed, validated string, or null when
// `baseUrl` was omitted/blank — never throws.
function parseBaseUrl(raw: string | undefined): { ok: true; value: string | null } | { ok: false } {
  if (raw === undefined) return { ok: true, value: null };
  if (typeof raw !== "string") return { ok: false };
  const trimmed = raw.trim();
  if (!trimmed) return { ok: true, value: null };
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return { ok: false };
  } catch {
    return { ok: false };
  }
  return { ok: true, value: trimmed };
}

export interface CreatedProjectRow {
  id: string;
  name: string;
  dsn_public_key: string;
}

// One statement, so a double click cannot create two projects with one name (issue #150). Returns
// null when the name is taken. SQLite would hand the id of a deleted last project to the next one,
// along with its log export bucket and any data still in a queue, so deleted ids are skipped.
//
// migration 0009: `projects.id` is an INTEGER PRIMARY KEY because the Sentry SDK only accepts a
// numeric project id in a DSN; the CAST keeps it the opaque string every caller expects.
export async function insertProject(
  db: D1Database,
  name: string,
): Promise<CreatedProjectRow | null> {
  return await db
    .prepare(
      `INSERT INTO projects (id, name, dsn_public_key)
       SELECT 1 + MAX(
           (SELECT COALESCE(MAX(id), 0) FROM projects),
           (SELECT COALESCE(MAX(CAST(json_extract(before_json, '$.projectId') AS INTEGER)), 0)
            FROM audit_log WHERE action = 'project.delete')
         ), ?1, lower(hex(randomblob(16)))
       WHERE NOT EXISTS (SELECT 1 FROM projects WHERE name = ?1 COLLATE NOCASE)
       RETURNING CAST(id AS TEXT) AS id, name, dsn_public_key`,
    )
    .bind(name)
    .first<CreatedProjectRow>();
}

// contracts/projects-internal-api.md's POST /api/internal/projects (specs/008-multi-project-support)
// — dsn_public_key generated via the exact SQL expression migration 0002 already uses to backfill
// "demo"'s own key (research.md §3), not a JS-computed value passed in.
projectsRoutes.post("/", async (c) => {
  const body = await c.req.json().catch(() => null) as CreateProjectBody | null;
  if (!body || typeof body.name !== "string" || !body.name.trim()) {
    return c.text("Bad Request", 400);
  }
  const baseUrlResult = parseBaseUrl(body.baseUrl);
  if (!baseUrlResult.ok) {
    return c.text("Bad Request", 400);
  }
  const baseUrl = baseUrlResult.value;

  const row = await insertProject(c.env.DB, body.name.trim());
  if (!row) return c.text("Conflict", 409);

  const identity = c.get("identity");
  await c.env.DB
    .prepare(`INSERT INTO audit_log (id, actor_sub, action, after_json) VALUES (?1, ?2, ?3, ?4)`)
    .bind(
      crypto.randomUUID(),
      identity.sub,
      "project.create",
      JSON.stringify({ projectId: row.id, name: row.name }),
    )
    .run();

  // issue #72 — seeding is a best-effort secondary step: it must never fail (or roll back) the
  // project creation it's part of, so any failure anywhere in here — including a bug in
  // seedDefaultUptimeChecks() itself, not just the failures it already catches internally — is
  // caught and logged; the response only says that it happened (issue #261). Each successfully-seeded check gets its own
  // "check.create" audit_log row (Constitution Principle X), same action/shape as a user-initiated
  // check.create (uptime/routes.ts), plus a `seeded: true` marker so the audit trail can still
  // distinguish an automatic default from one a user made by hand.
  let seeded: SeededDefaultChecks = { checks: [], failed: false };
  if (baseUrl) {
    try {
      seeded = await seedDefaultUptimeChecks(c.env.DB, row.id, baseUrl);
      for (const check of seeded.checks) {
        await c.env.DB
          .prepare(
            `INSERT INTO audit_log (id, actor_sub, action, after_json) VALUES (?1, ?2, ?3, ?4)`,
          )
          .bind(
            crypto.randomUUID(),
            identity.sub,
            "check.create",
            JSON.stringify({
              checkId: check.id,
              name: check.name,
              type: check.type,
              target: check.target,
              projectId: row.id,
              seeded: true,
            }),
          )
          .run();
      }
    } catch (err) {
      seeded = { ...seeded, failed: true };
      console.error(`projects: failed to seed default uptime checks for project ${row.id}`, err);
    }
  }

  // research.md §3 — host derived from the request itself, correct in local/preview/production
  // alike, never hardcoded to the production custom domain.
  const host = new URL(c.req.url).host;
  const dsn = `https://${row.dsn_public_key}@${host}/${row.id}`;

  return c.json({
    id: row.id,
    name: row.name,
    dsn,
    checks: seeded.checks.map(({ id, name, target }) => ({ id, name, target })),
    checksFailed: seeded.failed,
  }, 201);
});

// issue #150 — the project, its telemetry and its settings. Cannot be undone.
projectsRoutes.delete("/:id", async (c) => {
  const projectId = c.req.param("id");
  if (!isNumericProjectId(projectId)) return c.text("Not Found", 404);
  const result = await deleteProject(c.env, projectId, c.get("identity").sub);
  if (result === "not-found") return c.text("Not Found", 404);
  if (result === "export-not-revoked") return c.text("Failed to revoke export access", 502);
  return c.body(null, 204);
});

// issue #192
projectsRoutes.post("/:id/dsn/rotate", async (c) => {
  const projectId = c.req.param("id");
  if (!isNumericProjectId(projectId)) return c.text("Not Found", 404);
  const key = await rotateDsnKey(c.env.DB, projectId, c.get("identity").sub);
  if (!key) return c.text("Conflict", 409);
  return c.json({ dsn: `https://${key}@${new URL(c.req.url).host}/${projectId}` });
});

projectsRoutes.delete("/:id/dsn/previous", async (c) => {
  const projectId = c.req.param("id");
  if (!isNumericProjectId(projectId)) return c.text("Not Found", 404);
  const revoked = await revokePreviousDsnKey(c.env.DB, projectId, c.get("identity").sub);
  return revoked ? c.body(null, 204) : c.text("Not Found", 404);
});

// Generous enough for a real source map (can run to low single-digit MB), bounded per
// contracts/internal-api.md's documented 413 response.
const MAX_SOURCE_MAP_BYTES = 5_000_000;

async function sha256Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

interface ReleaseRow {
  id: string;
}

// contracts/internal-api.md's POST /api/internal/projects/{id}/source-maps — research.md §7's
// deliberately-not-sentry-cli-shaped minimal upload endpoint.
projectsRoutes.post("/:id/source-maps", async (c) => {
  const projectId = c.req.param("id");
  const body = await c.req.parseBody();
  const release = body["release"];
  const minifiedPathPattern = body["minifiedPathPattern"];
  const file = body["file"];

  if (
    typeof release !== "string" || typeof minifiedPathPattern !== "string" ||
    !(file instanceof File)
  ) {
    return c.text("Bad Request", 400);
  }
  if (file.size > MAX_SOURCE_MAP_BYTES) {
    return c.text("Payload Too Large", 413);
  }

  // Implicitly creates the release row if it doesn't exist yet (data-model.md's Edge Case).
  let releaseRow = await c.env.DB
    .prepare(`SELECT id FROM releases WHERE project_id = ?1 AND version = ?2`)
    .bind(projectId, release)
    .first<ReleaseRow>();
  if (!releaseRow) {
    const releaseId = crypto.randomUUID();
    await c.env.DB
      .prepare(`INSERT INTO releases (id, project_id, version) VALUES (?1, ?2, ?3)`)
      .bind(releaseId, projectId, release)
      .run();
    releaseRow = { id: releaseId };
  }

  // research.md §7's object key scheme: {project_id}/{release}/{sha256(minified-path-pattern)}.
  const objectKey = `${projectId}/${release}/${await sha256Hex(minifiedPathPattern)}`;
  await c.env.SOURCE_MAPS.put(objectKey, await file.arrayBuffer());

  const id = crypto.randomUUID();
  await c.env.DB
    .prepare(
      `INSERT INTO source_maps (id, project_id, release_id, minified_path_pattern, r2_object_key,
                                size_bytes)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6)`,
    )
    .bind(id, projectId, releaseRow.id, minifiedPathPattern, objectKey, file.size)
    .run();

  // Constitution Principle X — every admin mutation is recorded.
  const identity = c.get("identity");
  await c.env.DB
    .prepare(`INSERT INTO audit_log (id, actor_sub, action, after_json) VALUES (?1, ?2, ?3, ?4)`)
    .bind(
      crypto.randomUUID(),
      identity.sub,
      "source_map.upload",
      JSON.stringify({ projectId, release, minifiedPathPattern, sourceMapId: id }),
    )
    .run();

  return c.json({ id }, 201);
});

// issue #240 — what the stored maps take up, by upload, so old ones can be deleted.
projectsRoutes.get("/:id/source-maps", async (c) => {
  const projectId = c.req.param("id");
  if (!isNumericProjectId(projectId)) return c.text("Not Found", 404);
  return c.json(await listSourceMapUploads(c.env.DB, c.env.SOURCE_MAPS, projectId));
});

// Deletes one upload from that list: `releaseId` is empty for maps stored without a release.
projectsRoutes.delete("/:id/source-maps", async (c) => {
  const projectId = c.req.param("id");
  const releaseId = c.req.query("releaseId");
  const uploadedAt = c.req.query("uploadedAt");
  if (!isNumericProjectId(projectId)) return c.text("Not Found", 404);
  if (releaseId === undefined || !uploadedAt) return c.text("Bad Request", 400);
  const deleted = await deleteSourceMapUpload(c.env.DB, c.env.SOURCE_MAPS, {
    projectId,
    releaseId: releaseId || null,
    uploadedAt,
    actorSub: c.get("identity").sub,
  });
  if (deleted === 0) return c.text("Not Found", 404);
  return c.json({ deleted });
});

interface SourceMapDeleteRow {
  id: string;
  r2_object_key: string;
}

// issue #125 — nothing previously existed to remove a bad/malformed source_maps row, so once one
// was uploaded it permanently 500'd every subsequent event referencing it (loadTracer() now also
// guards the parse itself, but a bad upload should also be removable/replaceable). Path convention
// matches apiTokensRoutes' `DELETE /:id/api-tokens/:tokenId`.
//
// The R2 object is only deleted once no other source_maps row still references the same key — the
// upload route's key is deterministic per project/release/path, so re-uploading the same
// release+path combination without ever deleting the earlier row leaves multiple D1 rows pointing
// at one (repeatedly overwritten) R2 object.
projectsRoutes.delete("/:id/source-maps/:sourceMapId", async (c) => {
  const projectId = c.req.param("id");
  const sourceMapId = c.req.param("sourceMapId");

  const existing = await c.env.DB
    .prepare(`SELECT id, r2_object_key FROM source_maps WHERE id = ?1 AND project_id = ?2`)
    .bind(sourceMapId, projectId)
    .first<SourceMapDeleteRow>();
  if (!existing) return c.text("Not Found", 404);

  await c.env.DB
    .prepare(`DELETE FROM source_maps WHERE id = ?1`)
    .bind(sourceMapId)
    .run();

  const stillReferenced = await c.env.DB
    .prepare(`SELECT id FROM source_maps WHERE r2_object_key = ?1 LIMIT 1`)
    .bind(existing.r2_object_key)
    .first();
  if (!stillReferenced) {
    await c.env.SOURCE_MAPS.delete(existing.r2_object_key);
  }

  // Constitution Principle X — every admin mutation is recorded.
  const identity = c.get("identity");
  await c.env.DB
    .prepare(`INSERT INTO audit_log (id, actor_sub, action, before_json) VALUES (?1, ?2, ?3, ?4)`)
    .bind(
      crypto.randomUUID(),
      identity.sub,
      "source_map.delete",
      JSON.stringify({ projectId, sourceMapId }),
    )
    .run();

  return c.body(null, 200);
});
