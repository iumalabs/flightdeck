import {
  GITHUB_HEADERS,
  githubApiUrl,
  requestInstallationTokenResponse,
  signAppJwt,
} from "./app-auth.ts";
import type { GithubEnv } from "./app-auth.ts";

const TIMEOUT_MS = 10_000;
// GitHub's own limits are 256 and 65536 characters.
const MAX_TITLE_LENGTH = 256;
const MAX_BODY_LENGTH = 20_000;

export interface GithubLink {
  /** The GitHub issue created for this issue. */
  githubIssue: { number: number; url: string } | null;
  /** "owner/repo" when the GitHub App is connected, so that FlightDeck can create an issue there. */
  githubRepository: string | null;
}

export interface NewGithubIssue {
  /** The "owner/repo" that the person was shown. */
  repository: string;
  title: string;
  body: string;
}

type Failure = { ok: false; status: 404 | 409 | 502; message: string };
export type CreateResult = { ok: true; number: number; url: string } | Failure;

interface Repository {
  owner: string;
  repo: string;
  installationId: string;
}

const failure = (status: Failure["status"], message: string): Failure => ({
  ok: false,
  status,
  message,
});

const issueUrl = (owner: string, repo: string, number: number) =>
  `https://github.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues/${number}`;

function loadRepository(db: D1Database, projectId: string): Promise<Repository | null> {
  return db
    .prepare(
      `SELECT installation_id AS installationId, owner, repo
       FROM repository_connections WHERE project_id = ?1 AND installation_id IS NOT NULL`,
    )
    .bind(projectId)
    .first<Repository>();
}

export async function loadGithubLink(
  db: D1Database,
  projectId: string,
  issueId: string,
): Promise<GithubLink> {
  const [repository, created] = await Promise.all([
    loadRepository(db, projectId),
    db
      .prepare(
        `SELECT owner, repo, number FROM github_issues WHERE issue_id = ?1 AND number IS NOT NULL`,
      )
      .bind(issueId)
      .first<{ owner: string; repo: string; number: number }>(),
  ]);
  return {
    githubIssue: created
      ? { number: created.number, url: issueUrl(created.owner, created.repo, created.number) }
      : null,
    githubRepository: repository ? `${repository.owner}/${repository.repo}` : null,
  };
}

export function parseNewGithubIssue(body: unknown): NewGithubIssue | null {
  const { repository, title, body: text } = (body ?? {}) as Record<string, unknown>;
  if (typeof repository !== "string" || typeof title !== "string" || typeof text !== "string") {
    return null;
  }
  if (!title.trim() || title.length > MAX_TITLE_LENGTH || text.length > MAX_BODY_LENGTH) {
    return null;
  }
  return { repository, title: title.trim(), body: text };
}

/** Creates a GitHub issue as the GitHub App and remembers its number. */
export async function createGithubIssue(
  env: GithubEnv & { DB: D1Database },
  projectId: string,
  issueId: string,
  actorSub: string,
  text: NewGithubIssue,
): Promise<CreateResult> {
  const target = await loadRepository(env.DB, projectId);
  if (!target) return failure(404, "No repository is connected through the GitHub App.");
  const { owner, repo } = target;
  // The text was approved for the readers of one repository, not for those of another.
  if (text.repository !== `${owner}/${repo}`) {
    return failure(409, "Another repository has been connected. Reload the page and try again.");
  }

  // An attempt that was cut off leaves its row behind; it no longer counts after two minutes.
  const claim = await env.DB
    .prepare(
      `INSERT INTO github_issues (issue_id, owner, repo) VALUES (?1, ?2, ?3)
       ON CONFLICT(issue_id) DO UPDATE SET owner = ?2, repo = ?3, created_at = datetime('now')
       WHERE number IS NULL AND created_at < datetime('now', '-2 minutes')`,
    )
    .bind(issueId, owner, repo)
    .run();
  if (claim.meta.changes === 0) {
    return failure(409, "Somebody else has just created a GitHub issue for this. Reload the page.");
  }

  const result = await postIssue(env, target, text);
  if (!result.ok) {
    await env.DB
      .prepare(`DELETE FROM github_issues WHERE issue_id = ?1 AND number IS NULL`)
      .bind(issueId)
      .run();
    return result;
  }

  await env.DB.batch([
    env.DB
      .prepare(`UPDATE github_issues SET number = ?2 WHERE issue_id = ?1`)
      .bind(issueId, result.number),
    env.DB
      .prepare(`INSERT INTO audit_log (id, actor_sub, action, after_json) VALUES (?1, ?2, ?3, ?4)`)
      .bind(
        crypto.randomUUID(),
        actorSub,
        "github.create_issue",
        JSON.stringify({ issueId, repository: text.repository, number: result.number }),
      ),
  ]);
  return result;
}

async function postIssue(
  env: GithubEnv,
  { owner, repo, installationId }: Repository,
  { title, body }: NewGithubIssue,
): Promise<CreateResult> {
  const name = `${owner}/${repo}`;
  const notAllowed = failure(
    502,
    `FlightDeck's GitHub App may not create issues in ${name}. It needs access to this repository and the permission "Issues: Read and write".`,
  );

  let token: string;
  try {
    const appJwt = await signAppJwt(env.GITHUB_APP_ID, env.GITHUB_APP_PRIVATE_KEY);
    // Good for nothing but the issues of this repository.
    const response = await requestInstallationTokenResponse(env, appJwt, installationId, {
      repositories: [repo],
      permissions: { issues: "write" },
    });
    if (response.status === 422) return notAllowed;
    if (response.status === 403 || response.status === 404) {
      return failure(502, `FlightDeck's GitHub App is not installed for ${name} any more.`);
    }
    if (!response.ok) {
      return failure(502, `GitHub did not accept FlightDeck's GitHub App (${response.status}).`);
    }
    token = (await response.json() as { token: string }).token;
  } catch {
    return failure(502, "GitHub could not be reached. Nothing was created.");
  }

  try {
    const response = await fetch(
      `${githubApiUrl(env)}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues`,
      {
        method: "POST",
        headers: { ...GITHUB_HEADERS, Authorization: `Bearer ${token}` },
        body: JSON.stringify({ title, body }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      },
    );
    if (response.status === 410) return failure(502, `Issues are turned off in ${name}.`);
    if (response.status === 403 || response.status === 404) return notAllowed;
    if (!response.ok) {
      return failure(502, `GitHub did not create the issue (${response.status}).`);
    }
    const { number } = await response.json() as { number: unknown };
    if (!Number.isInteger(number)) throw new Error("no issue number");
    return { ok: true, number: number as number, url: issueUrl(owner, repo, number as number) };
  } catch {
    return failure(
      502,
      `GitHub's answer got lost, so the issue may exist. Check ${name} before you try again.`,
    );
  }
}
