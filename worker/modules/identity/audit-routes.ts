import { Hono } from "hono";
import { sessionAuth } from "../../auth/session.ts";
import type { SessionIdentity } from "../../auth/session.ts";

// Read side of the audit log (issue #194). Open to every signed-in user: knowing who changed what is
// for the whole team (constitution Principle X).
export const auditRoutes = new Hono<
  { Bindings: { DB: D1Database }; Variables: { identity: SessionIdentity } }
>();

auditRoutes.use("*", sessionAuth);

const PAGE_SIZE = 50;

interface AuditRow {
  position: number;
  action: string;
  before_json: string | null;
  after_json: string | null;
  created_at: string;
  actor: string | null;
}

// Webhook addresses usually carry their secret in the path or the query, so only the host is shown.
function withoutSecrets(name: string, value: unknown): unknown {
  if (name !== "webhookUrl" || typeof value !== "string" || !value) return value;
  try {
    return `${new URL(value).origin}/…`;
  } catch {
    return "[hidden]";
  }
}

export function parseDetails(json: string | null): Record<string, unknown> {
  if (!json) return {};
  try {
    const parsed: unknown = JSON.parse(json);
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return Object.fromEntries(
      Object.entries(parsed).map(([name, value]) => [name, withoutSecrets(name, value)]),
    );
  } catch {
    return {};
  }
}

// Newest first. rowid is the cursor because created_at has whole seconds, and one request can write
// several records.
auditRoutes.get("/", async (c) => {
  const before = Number(c.req.query("before") ?? Number.MAX_SAFE_INTEGER);
  if (!Number.isSafeInteger(before) || before < 1) return c.text("Bad Request", 400);

  const { results } = await c.env.DB
    .prepare(
      `SELECT a.rowid AS position, a.action, a.before_json, a.after_json, a.created_at,
         u.email AS actor
       FROM audit_log a LEFT JOIN users u ON u.sub = a.actor_sub
       WHERE a.rowid < ?1 ORDER BY a.rowid DESC LIMIT ?2`,
    )
    .bind(before, PAGE_SIZE + 1)
    .all<AuditRow>();
  const rows = results ?? [];
  const page = rows.slice(0, PAGE_SIZE);
  return c.json({
    entries: page.map((row) => ({
      id: row.position,
      action: row.action,
      actor: row.actor,
      createdAt: row.created_at,
      details: { ...parseDetails(row.before_json), ...parseDetails(row.after_json) },
    })),
    next: rows.length > PAGE_SIZE ? page[page.length - 1].position : null,
  });
});
