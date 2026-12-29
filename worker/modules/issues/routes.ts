import { Hono } from "hono";
import { sessionAuth } from "../../auth/session.ts";
import type { SessionIdentity } from "../../auth/session.ts";
import type { StackFrame } from "../ingest/types.ts";
import { deriveCulpritFrame } from "../ingest/fingerprint.ts";
import { resolveOrCreateRelease } from "../ingest/release-lookup.ts";
import { repositoryUrl } from "../releases/commit-name.ts";
import type { GithubEnv } from "../github/app-auth.ts";
import { createGithubIssue, loadGithubLink, parseNewGithubIssue } from "../github/issue-link.ts";
import { lookupSuspectCommit } from "../github/suspect-commit.ts";
import { resolveRequestedProject } from "../projects/resolve.ts";
import { listEvents, loadEvent, shapeEvent } from "./events.ts";
import { listIssues, parseFilter, summarizeIssues } from "./list.ts";
import { changeStatus, parseStatusChange } from "./status.ts";
import { loadIssueTrend } from "./trend.ts";

interface Env extends GithubEnv {
  DB: D1Database;
}

export const issuesRoutes = new Hono<
  { Bindings: Env; Variables: { identity: SessionIdentity } }
>();

issuesRoutes.use("*", sessionAuth);

interface IssueRow {
  id: string;
  project_id: string;
  title: string;
  culprit: string | null;
  level: string;
  event_count: number;
  first_seen: string;
  last_seen: string;
  status: string;
  resolved_mode: string | null;
}

// contracts/internal-api.md (specs/002-error-monitoring), scoped by ?project= (specs/008-multi-
// project-support research.md §2). Shows unresolved issues unless ?status= says otherwise.
issuesRoutes.get("/", async (c) => {
  const project = await resolveRequestedProject(c.env.DB, c.req.query("project") ?? null);
  if (!project) return c.json({ issues: [], total: 0, environments: [] });
  return c.json(await listIssues(c.env.DB, project.id, parseFilter((name) => c.req.query(name))));
});

issuesRoutes.get("/summary", async (c) => {
  const project = await resolveRequestedProject(c.env.DB, c.req.query("project") ?? null);
  if (!project) return c.text("Not Found", 404);
  return c.json(await summarizeIssues(c.env.DB, project.id));
});

issuesRoutes.post("/status", async (c) => {
  const change = parseStatusChange(await c.req.json().catch(() => null));
  if (!change) return c.text("Bad Request", 400);
  const project = await resolveRequestedProject(c.env.DB, c.req.query("project") ?? null);
  if (!project) return c.text("Not Found", 404);
  const changed = await changeStatus(c.env.DB, project.id, c.get("identity").sub, change);
  return c.json({ status: change.status, changed });
});

// contracts/internal-api.md's GET /api/internal/issues/{id} — the latest event's stack trace,
// breadcrumbs, and tags/context, plus the suspect commit (spec FR-011, research.md §10) when a
// GitHub repo is connected.
issuesRoutes.get("/:id", async (c) => {
  const id = c.req.param("id");
  const project = await resolveRequestedProject(c.env.DB, c.req.query("project") ?? null);
  if (!project) return c.text("Not Found", 404);

  const issue = await c.env.DB
    .prepare(
      `SELECT id, project_id, title, culprit, level, event_count, first_seen, last_seen, status, resolved_mode
       FROM issues WHERE id = ?1 AND project_id = ?2`,
    )
    .bind(id, project.id)
    .first<IssueRow>();

  if (!issue) {
    return c.text("Not Found", 404);
  }

  const latest = await loadEvent(c.env.DB, id);
  let culpritFrame: StackFrame | null = null;
  try {
    culpritFrame = latest?.payload ? deriveCulpritFrame(latest.payload) : null;
  } catch {
    culpritFrame = null;
  }

  // Belt-and-suspenders: lookupSuspectCommit is documented to resolve to null (never throw) on
  // every failure mode it knows about, but an unexpected throw here must still degrade to "no
  // suspect commit shown" rather than 500ing the whole issue-detail response — same
  // try/catch-and-continue treatment as the culprit frame above.
  let suspectCommit = null;
  try {
    suspectCommit = await lookupSuspectCommit(
      c.env.DB,
      c.env,
      issue.project_id,
      culpritFrame?.filename,
    );
  } catch {
    suspectCommit = null;
  }

  // contracts/feedback-internal-api.md's addition (specs/007-user-feedback) — non-empty only when
  // at least one Feedback row's issue_id matches (FR-008); an empty array is what tells the
  // frontend to render no feedback section at all, not an empty-state placeholder.
  const { results: feedbackRows } = await c.env.DB
    .prepare(
      `SELECT id, message, name, contact_email, received_at
       FROM feedback WHERE issue_id = ?1 ORDER BY received_at DESC`,
    )
    .bind(id)
    .all<
      {
        id: string;
        message: string;
        name: string | null;
        contact_email: string | null;
        received_at: string;
      }
    >();

  return c.json({
    id: issue.id,
    title: issue.title,
    culprit: issue.culprit,
    level: issue.level,
    eventCount: issue.event_count,
    firstSeen: issue.first_seen,
    lastSeen: issue.last_seen,
    latestEvent: latest?.payload ? shapeEvent(latest.payload) : null,
    // Where the latest event stands among the stored ones, for stepping through them (issue #209).
    latestEventId: latest?.id ?? null,
    olderEventId: latest?.olderId ?? null,
    // T050 (specs/002-error-monitoring Phase 8 Convergence, spec.md's Edge Case "An issue's only
    // recorded occurrence ages past the retention window" / FR-015) — distinguishes "no
    // stack trace/breadcrumbs were ever recorded" (an events row exists, its payload just never
    // carried that data) from "this issue's only occurrence(s) aged out under retention" (no
    // events row exists at all for this issue, even though `event_count` — which retention never
    // decrements, worker/modules/ingest/retention.ts's pruneOldEvents deletes from `events` only —
    // proves at least one WAS ingested). Every issue's `event_count` starts at 1 at creation
    // (routes.ts's "event" item dispatch inserts the issue and its first event together), so a
    // missing `latest` here can only mean retention pruned it, never "no event ever
    // existed."
    eventDataRetained: latest !== null,
    suspectCommit,
    // contracts/traces-internal-api.md's addition (specs/003-distributed-tracing) — the latest
    // event's trace_id, null when it carried no contexts.trace (spec FR-009, "absent, not an
    // error state").
    traceId: latest?.traceId ?? null,
    // issue #129 — the latest event's environment, null when no event carried one (or none
    // retained).
    environment: latest?.environment ?? null,
    release: latest?.release ?? null,
    repositoryUrl: await repositoryUrl(c.env.DB, issue.project_id),
    ...await loadGithubLink(c.env.DB, issue.project_id, id),
    latestEventAt: latest?.receivedAt ?? null,
    trend: await loadIssueTrend(c.env.DB, id),
    status: issue.status,
    regressed: issue.status === "unresolved" && issue.resolved_mode !== null,
    feedback: (feedbackRows ?? []).map((row) => ({
      id: row.id,
      message: row.message,
      name: row.name,
      contactEmail: row.contact_email,
      receivedAt: row.received_at,
    })),
  });
});

// Events of an issue, scoped to the project like the issue itself.
async function ownsIssue(db: D1Database, issueId: string, project: string | undefined) {
  const resolved = await resolveRequestedProject(db, project ?? null);
  return resolved !== null &&
    await db.prepare(`SELECT 1 FROM issues WHERE id = ?1 AND project_id = ?2`)
        .bind(issueId, resolved.id).first() !== null;
}

issuesRoutes.get("/:id/events", async (c) => {
  const id = c.req.param("id");
  if (!await ownsIssue(c.env.DB, id, c.req.query("project"))) return c.text("Not Found", 404);
  return c.json(await listEvents(c.env.DB, id, c.req.query("before") ?? null));
});

issuesRoutes.get("/:id/events/:eventId", async (c) => {
  const id = c.req.param("id");
  if (!await ownsIssue(c.env.DB, id, c.req.query("project"))) return c.text("Not Found", 404);
  const event = await loadEvent(c.env.DB, id, c.req.param("eventId"));
  if (!event) return c.text("Not Found", 404);
  const { payload, ...rest } = event;
  return c.json({ ...rest, details: payload && shapeEvent(payload) });
});

// Creates a GitHub issue with a text that a person has checked (issue #251).
issuesRoutes.post("/:id/github-issue", async (c) => {
  const id = c.req.param("id");
  const text = parseNewGithubIssue(await c.req.json().catch(() => null));
  if (!text) return c.text("Bad Request", 400);
  const project = await resolveRequestedProject(c.env.DB, c.req.query("project") ?? null);
  if (!project || !await ownsIssue(c.env.DB, id, project.id)) return c.text("Not Found", 404);

  const creating = createGithubIssue(c.env, project.id, id, c.get("identity").sub, text);
  // Runs to the end when the person leaves the page, or the number would be lost.
  c.executionCtx.waitUntil(creating);
  const result = await creating;
  if (!result.ok) return c.text(result.message, result.status);
  return c.json({ number: result.number, url: result.url }, 201);
});

interface ResolveBody {
  mode?: "exact" | "next-release";
  releaseId?: string;
}

// contracts/releases-internal-api.md's POST /api/internal/issues/{id}/resolve (specs/005-releases).
issuesRoutes.post("/:id/resolve", async (c) => {
  const id = c.req.param("id");
  const body = await c.req.json().catch(() => null) as ResolveBody | null;
  if (!body || (body.mode !== "exact" && body.mode !== "next-release")) {
    return c.text("Bad Request", 400);
  }

  const issue = await c.env.DB
    .prepare(`SELECT id, project_id FROM issues WHERE id = ?1`)
    .bind(id)
    .first<{ id: string; project_id: string }>();
  if (!issue) return c.text("Not Found", 404);

  let releaseId = body.releaseId ?? null;
  if (body.mode === "exact" && !releaseId) {
    // Defaults to the latest event's release. Events do not register releases themselves, so it may
    // have no row yet; without one the resolution would lose track of which release it refers to.
    const latest = await c.env.DB
      .prepare(`SELECT release FROM events WHERE issue_id = ?1 ORDER BY received_at DESC LIMIT 1`)
      .bind(id)
      .first<{ release: string | null }>();
    if (latest?.release) {
      releaseId = (await resolveOrCreateRelease(c.env.DB, issue.project_id, latest.release)).id;
    }
  } else if (body.mode === "next-release") {
    // The resolution-time latest known release (research.md §7) — the comparison basis is
    // recomputed relative to THIS at regression-check time, not fixed at resolve time.
    const latest = await c.env.DB
      .prepare(`SELECT id FROM releases WHERE project_id = ?1 ORDER BY created_at DESC LIMIT 1`)
      .bind(issue.project_id)
      .first<{ id: string }>();
    releaseId = latest?.id ?? null;
  }

  await c.env.DB.batch([
    c.env.DB
      .prepare(
        `UPDATE issues SET status = 'resolved', resolved_release_id = ?2, resolved_mode = ?3 WHERE id = ?1`,
      )
      .bind(id, releaseId, body.mode),
    c.env.DB
      .prepare(`INSERT INTO audit_log (id, actor_sub, action, after_json) VALUES (?1, ?2, ?3, ?4)`)
      .bind(
        crypto.randomUUID(),
        c.get("identity").sub,
        "issue.resolve",
        JSON.stringify({ issueId: id, mode: body.mode, releaseId }),
      ),
  ]);

  return c.json({ status: "resolved", resolvedReleaseId: releaseId, resolvedMode: body.mode });
});

// Reopens a resolved issue. The resolution is cleared entirely: a manual reopen is not a
// regression, and `regressed` is inferred from a leftover resolved_mode.
issuesRoutes.post("/:id/unresolve", async (c) => {
  const id = c.req.param("id");
  const identity = c.get("identity");
  const issue = await c.env.DB
    .prepare(`SELECT id FROM issues WHERE id = ?1`)
    .bind(id)
    .first<{ id: string }>();
  if (!issue) return c.text("Not Found", 404);

  await c.env.DB.batch([
    c.env.DB
      .prepare(
        `UPDATE issues SET status = 'unresolved', resolved_release_id = NULL, resolved_mode = NULL WHERE id = ?1`,
      )
      .bind(id),
    c.env.DB
      .prepare(`INSERT INTO audit_log (id, actor_sub, action, after_json) VALUES (?1, ?2, ?3, ?4)`)
      .bind(
        crypto.randomUUID(),
        identity.sub,
        "issue.unresolve",
        JSON.stringify({ issueId: id }),
      ),
  ]);

  return c.json({ status: "unresolved" });
});
