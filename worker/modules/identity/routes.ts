import { Hono } from "hono";
import { sessionAuth } from "../../auth/session.ts";
import type { SessionIdentity } from "../../auth/session.ts";
import { findRole } from "./users.ts";

interface Env {
  DB: D1Database;
  SESSION_SECRET: string;
}

export const identityRoutes = new Hono<
  { Bindings: Env; Variables: { identity: SessionIdentity } }
>();

identityRoutes.use("*", sessionAuth);

identityRoutes.get("/me", async (c) => {
  const identity = c.get("identity");
  // The current role, which may have changed since the session was issued.
  const role = await findRole(c.env.DB, identity.sub) ?? "member";
  return c.json({ sub: identity.sub, email: identity.email, role });
});

interface ProjectRow {
  id: string;
  name: string;
  dsn_public_key: string;
  dsn_rotating: number;
}

// The DSN's public key is, per its name, public — meant to be embedded directly in client-side
// SDK code (issues/24), unlike the API tokens/log-export credentials elsewhere in this app that
// really are secrets shown once. Returning it here (not just at creation time) is what lets
// InstallSdkScreen render a real, working DSN for a project created in an earlier session.
identityRoutes.get("/projects", async (c) => {
  const { results } = await c.env.DB
    // CAST(id AS TEXT) — migration 0009 made `id` an INTEGER PRIMARY KEY; the frontend's Project
    // type (app/lib/use-selected-project.ts) treats id as an opaque string, comparing it with
    // `===` against a value read out of sessionStorage (always a string), so a raw JSON number
    // here would silently break selection.
    .prepare(
      `SELECT CAST(id AS TEXT) AS id, name, dsn_public_key,
         dsn_previous_public_key IS NOT NULL AS dsn_rotating
       FROM projects ORDER BY created_at ASC`,
    )
    .all<ProjectRow>();
  const host = new URL(c.req.url).host;
  return c.json({
    projects: (results ?? []).map((row) => ({
      id: row.id,
      name: row.name,
      dsn: `https://${row.dsn_public_key}@${host}/${row.id}`,
      // The key before this one still works and is waiting to be revoked.
      dsnRotating: row.dsn_rotating === 1,
    })),
  });
});
