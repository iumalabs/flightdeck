import { Hono } from "hono";
import { sessionAuth } from "../../auth/session.ts";
import type { SessionIdentity } from "../../auth/session.ts";
import { verifyInstallationCoversRepo } from "./verify-connection.ts";

interface Env {
  DB: D1Database;
  GITHUB_APP_ID: string;
  GITHUB_APP_PRIVATE_KEY: string;
}

export const githubRoutes = new Hono<
  { Bindings: Env; Variables: { identity: SessionIdentity } }
>();

githubRoutes.use("*", sessionAuth);

interface ConnectBody {
  installationId?: string;
  owner?: string;
  repo?: string;
}

// The names GitHub allows. They become part of links and of GitHub API paths.
const OWNER = /^[a-z\d][a-z\d_-]{0,38}$/i;
const REPO = /^(?!\.{1,2}$)[\w.-]{1,100}$/;

githubRoutes.get("/:id/github", async (c) => {
  const connection = await c.env.DB
    .prepare(
      `SELECT owner, repo, installation_id AS installationId
       FROM repository_connections WHERE project_id = ?1`,
    )
    .bind(c.req.param("id"))
    .first<{ owner: string; repo: string; installationId: string | null }>();
  return c.json({ connection });
});

// contracts/internal-api.md's POST /api/internal/projects/{id}/github/connect. The installation ID
// of the GitHub App is only needed for suspect commits (issue #257).
githubRoutes.post("/:id/github/connect", async (c) => {
  const projectId = c.req.param("id");
  const body = await c.req.json().catch(() => null) as ConnectBody | null;
  if (
    !body || typeof body.owner !== "string" || typeof body.repo !== "string" ||
    (body.installationId !== undefined && typeof body.installationId !== "string")
  ) {
    return c.text("Bad Request", 400);
  }
  if (!OWNER.test(body.owner)) return c.text("This is not a valid GitHub owner.", 400);
  if (!REPO.test(body.repo)) return c.text("This is not a valid repository name.", 400);

  // issue #98: GitHub confirms that the installation exists and covers the repository before
  // anything is stored. Without an installation there are no credentials to ask with.
  if (body.installationId !== undefined) {
    // Interpolated into a GitHub API path signed with the App's own credentials.
    if (!/^\d+$/.test(body.installationId)) {
      return c.text("The installation ID must be a number.", 400);
    }
    const verification = await verifyInstallationCoversRepo(
      c.env.GITHUB_APP_ID,
      c.env.GITHUB_APP_PRIVATE_KEY,
      body.installationId,
      body.owner,
      body.repo,
    );
    if (!verification.ok) {
      return c.text(verification.message, verification.status);
    }
  }

  // spec FR-009: exactly one connection per project.
  await c.env.DB
    .prepare(
      `INSERT INTO repository_connections (project_id, owner, repo, installation_id)
       VALUES (?1, ?2, ?3, ?4)
       ON CONFLICT(project_id) DO UPDATE SET
         owner = ?2, repo = ?3, installation_id = ?4, connected_at = datetime('now')`,
    )
    .bind(projectId, body.owner, body.repo, body.installationId ?? null)
    .run();

  const identity = c.get("identity");
  await c.env.DB
    .prepare(`INSERT INTO audit_log (id, actor_sub, action, after_json) VALUES (?1, ?2, ?3, ?4)`)
    .bind(
      crypto.randomUUID(),
      identity.sub,
      "github.connect",
      JSON.stringify({ projectId, owner: body.owner, repo: body.repo }),
    )
    .run();

  return c.json({ owner: body.owner, repo: body.repo }, 200);
});

// contracts/internal-api.md's DELETE /api/internal/projects/{id}/github — idempotent, 200 even
// when nothing was connected.
githubRoutes.delete("/:id/github", async (c) => {
  const projectId = c.req.param("id");
  await c.env.DB
    .prepare(`DELETE FROM repository_connections WHERE project_id = ?1`)
    .bind(projectId)
    .run();

  const identity = c.get("identity");
  await c.env.DB
    .prepare(`INSERT INTO audit_log (id, actor_sub, action, before_json) VALUES (?1, ?2, ?3, ?4)`)
    .bind(crypto.randomUUID(), identity.sub, "github.disconnect", JSON.stringify({ projectId }))
    .run();

  return c.body(null, 200);
});
