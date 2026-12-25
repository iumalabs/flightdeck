import { Hono } from "hono";
import type { SessionIdentity } from "../../auth/session.ts";

export const membersRoutes = new Hono<
  { Bindings: { DB: D1Database }; Variables: { identity: SessionIdentity } }
>();

interface MemberRow {
  sub: string;
  email: string;
  role: string;
  last_seen_at: string;
}

membersRoutes.get("/", async (c) => {
  const { results } = await c.env.DB
    .prepare(`SELECT sub, email, role, last_seen_at FROM users ORDER BY email, sub`)
    .all<MemberRow>();
  return c.json({
    members: (results ?? []).map((row) => ({
      sub: row.sub,
      email: row.email,
      role: row.role,
      lastSeenAt: row.last_seen_at,
    })),
  });
});

export type ChangeRoleResult = "changed" | "unchanged" | "not-found" | "last-admin";

// The rule that an admin must remain is part of both statements, so two admins demoting each other
// at the same moment cannot leave the installation without one.
const CHANGE_ALLOWED = `sub = ?1 AND role <> ?2 AND (
  ?2 = 'admin' OR EXISTS (SELECT 1 FROM users WHERE role = 'admin' AND sub <> ?1)
)`;

export async function changeRole(
  db: D1Database,
  sub: string,
  role: "admin" | "member",
  actorSub: string,
): Promise<ChangeRoleResult> {
  const [, updated] = await db.batch([
    db
      .prepare(
        `INSERT INTO audit_log (id, actor_sub, action, before_json, after_json)
         SELECT ?3, ?4, 'member.role',
           json_object('sub', sub, 'email', email, 'role', role),
           json_object('sub', sub, 'email', email, 'role', ?2)
         FROM users WHERE ${CHANGE_ALLOWED}`,
      )
      .bind(sub, role, crypto.randomUUID(), actorSub),
    db.prepare(`UPDATE users SET role = ?2 WHERE ${CHANGE_ALLOWED}`).bind(sub, role),
  ]);
  if ((updated.meta.changes ?? 0) > 0) return "changed";

  const user = await db
    .prepare(`SELECT role FROM users WHERE sub = ?1`)
    .bind(sub)
    .first<{ role: string }>();
  if (!user) return "not-found";
  return user.role === role ? "unchanged" : "last-admin";
}

membersRoutes.patch("/:sub", async (c) => {
  const body = await c.req.json().catch(() => null) as { role?: unknown } | null;
  const role = body?.role;
  if (role !== "admin" && role !== "member") return c.text("Bad Request", 400);

  const sub = c.req.param("sub");
  const result = await changeRole(c.env.DB, sub, role, c.get("identity").sub);
  if (result === "not-found") return c.text("Not Found", 404);
  if (result === "last-admin") return c.text("At least one admin is required", 409);
  return c.json({ sub, role });
});
