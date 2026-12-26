// SDKs often send a commit hash as the release (issue #227). It is recognized only to be shown as
// one: source maps and regression detection compare the stored value as it is.

/** The hash in lower case when a release is named after nothing but a commit, otherwise null. */
export function commitHash(version: string): string | null {
  // Digits alone are more likely a date or a build number.
  return /^[0-9a-f]{7,40}$/i.test(version) && /[a-f]/i.test(version) ? version.toLowerCase() : null;
}

/** The release in plain text, for messages: "1.2.3", or "commit 75363e8". */
export function releaseLabel(version: string): string {
  const hash = commitHash(version);
  return hash ? `commit ${hash.slice(0, 7)}` : version;
}

/** The GitHub repository connected to a project, such as "https://github.com/owner/repo". */
export async function repositoryUrl(db: D1Database, projectId: string): Promise<string | null> {
  const row = await db
    .prepare(`SELECT owner, repo FROM repository_connections WHERE project_id = ?1`)
    .bind(projectId)
    .first<{ owner: string; repo: string }>();
  return row &&
    `https://github.com/${encodeURIComponent(row.owner)}/${encodeURIComponent(row.repo)}`;
}
