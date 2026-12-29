# Internal API Contract Additions: Error Monitoring

All routes below are control-plane (constitution Principle I) and gated by the same `sessionAuth`
middleware Module 1 established — none are reachable via the DSN-authenticated ingest surface, and
the ingest surface is never reachable through these.

## `GET /api/internal/issues`

Returns the current project's issues, most-recently-active first.

**Response `200`**:

```json
{
  "issues": [
    {
      "id": "string",
      "title": "string",
      "culprit": "string|null",
      "level": "string",
      "eventCount": 0,
      "firstSeen": "string",
      "lastSeen": "string"
    }
  ]
}
```

## `GET /api/internal/issues/{id}`

Returns full detail for one issue, including its most recent event's resolved stack trace,
breadcrumbs, tags/context, and (if a repository is connected and a suspect commit resolves) the
suspect commit.

**Response `200`**:

```json
{
  "id": "string", "title": "string", "culprit": "string|null", "level": "string",
  "eventCount": 0, "firstSeen": "string", "lastSeen": "string",
  "latestEvent": {
    "stacktrace": { "frames": [ { "filename": "string", "function": "string", "lineno": 0, "colno": 0, "resolved": true } ] },
    "breadcrumbs": [ { "timestamp": "string", "category": "string|null", "message": "string|null", "level": "string" } ],
    "tags": {}, "contexts": {}
  } | null,
  "eventDataRetained": true,
  "suspectCommit": { "sha": "string", "message": "string", "author": "string", "url": "string" } | null,
  "repositoryUrl": "string|null",
  "githubRepository": "string|null",
  "githubIssue": { "number": 0, "url": "string" } | null
}
```

`githubRepository` is `owner/repo` when the project is connected through the GitHub App, so that
FlightDeck can create an issue there. `githubIssue` is the one it created.

`eventDataRetained` (spec.md's Edge Case "An issue's only recorded occurrence ages past the
retention window" / FR-015): `false` only when `latestEvent` is `null` AND the issue's own
`eventCount` is nonzero — i.e. at least one event WAS ingested for this issue, but none is left in
`events` (the retention job prunes `events` rows on its own window, never the `issues` aggregate row
itself). The frontend uses this to show "Detailed event data is no longer retained for this issue"
rather than "No stack trace recorded" / "No breadcrumbs recorded", which would otherwise read
identically whether the data simply never existed or aged out.

**Response `404`**: no issue with that id in the caller's project.

## `POST /api/internal/issues/{id}/github-issue`

Creates a GitHub issue as the GitHub App, with a text that the person has checked (issue #251).

**Request**: `{ "repository": "owner/repo", "title": "string", "body": "string" }`. `repository` is
the one the person was shown: the text was approved for its readers only.

**Behavior**: reserves the row in `github_issues`, so that an issue never gets two GitHub issues;
asks GitHub for a token that is only good for the issues of this repository; creates the issue;
stores its number and writes an `audit_log` entry. A failure releases the reservation.

**Response `201`**: `{ "number": 0, "url": "string" }`. **`400`**: a missing or too long text.
**`404`**: no such issue in the project, or no GitHub App connected. **`409`**: there is a GitHub
issue already, or another repository has been connected. **`502`**: GitHub refused or could not be
reached; the body says why.

## `POST /api/internal/projects/{id}/source-maps`

Uploads a source map for a release. FlightDeck's own minimal shape — deliberately not sentry-cli's
real endpoint (research.md §7).

**Request**: `multipart/form-data` — fields: `release` (string), `minifiedPathPattern` (string),
`file` (the source map content).

**Behavior**: creates the `release` row if it doesn't exist yet (spec's Edge Cases); stores the file
in R2 (research.md §7); writes the `source_maps` metadata row; writes an `audit_log` entry
(constitution Principle X, plan.md's Constitution Check).

**Response `201`**: `{ "id": "string" }`. **Response `413`**: file exceeds the configured maximum
size.

## `DELETE /api/internal/projects/{id}/source-maps/{sourceMapId}`

Removes a previously uploaded source map (issue #125) — lets a bad/malformed upload actually be
removed and replaced, rather than permanently leaving every subsequent event that references it
unresolved.

**Behavior**: deletes the `source_maps` row; deletes the underlying R2 object too, unless another
`source_maps` row still references the same object key (repeated uploads for the same
release/`minifiedPathPattern` share one R2 key); writes an `audit_log` entry.

**Response `200`**: empty body. **Response `404`**: no source map with that id in this project.

## `GET /api/internal/projects/{id}/github`

**Response `200`**:
`{ "connection": { "owner": "string", "repo": "string", "installationId": "string | null" } | null }`.

## `POST /api/internal/projects/{id}/github/connect`

Connects a GitHub repository. Links to GitHub only need `owner` and `repo` (issue #257). Suspect
commits and creating issues also need the installation ID of the GitHub App (research.md §10), which is checked with
GitHub before anything is stored (issue #98).

**Request**: `{ "owner": "string", "repo": "string", "installationId"?: "string" }`.

**Behavior**: upserts the project's single `repository_connections` row (spec FR-009: exactly one
per project); writes an `audit_log` entry.

**Response `200`**: `{ "owner": "string", "repo": "string" }`.

## `DELETE /api/internal/projects/{id}/github`

Disconnects the project's repository connection.

**Behavior**: deletes the `repository_connections` row; writes an `audit_log` entry. Idempotent —
deleting when nothing is connected is a `200`, not a `404`.

**Response `200`**: empty body.

## Non-goals for this contract

- No endpoint to browse/select which repository to connect from within FlightDeck's own UI beyond
  what the GitHub App's own installation flow already provides — this module doesn't build a GitHub
  repo picker, it records the installation flow's result.
- No issue resolve/ignore/assign endpoints — not required by any FR in spec.md.
