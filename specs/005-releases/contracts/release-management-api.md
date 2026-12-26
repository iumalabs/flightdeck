# Release Management API Contract: Releases (sentry-cli-compatible)

Authenticated by project-scoped API token (`Authorization: Bearer <token>`), NOT by session cookie
or DSN key (research.md §4) — a control-plane mechanism in bearer-token form, for non-browser CI/CD
clients. Path shapes match real `sentry-cli`/Sentry API exactly (research.md §1); `{org_slug}` is
accepted but never validated (research.md §3).

`tests/contract/sentry-cli.spec.ts` runs the real sentry-cli 3 against these endpoints (issue #232).

## `POST /api/0/organizations/{org_slug}/releases/`

Creates a release. `sentry-cli releases new <version>`.

**Request**: `{ "version": "string", "projects": ["string or number"], "ref": "string?", "url": "string?", "dateReleased": "string?" }`.
`{org_slug}` is ignored; `projects` (slugs, matching FlightDeck's project `id`) is how the release
is actually associated.

**Behavior**: creates the release for each named project (`UNIQUE(project_id, version)` — a repeat
call for an already-existing version is a no-op, spec FR-004). Writes `audit_log` (constitution
Principle X, actor = token's owning account).

**Response `201`**: the created (or existing, if idempotent no-op) release's fields, matching
Sentry's own release-object shape closely enough for `sentry-cli`'s own response parsing to
succeed. **Response `403`**: invalid/revoked token, or a project slug the token isn't scoped to.

## `POST /api/0/projects/{org_slug}/{project_slug}/releases/{version}/files/`

Uploads one source map, for builds without sentry-cli. `name` is the JavaScript file that the map
belongs to, such as `~/assets/index.js`. A map already stored under that name is replaced.

**Request**: `multipart/form-data` — `file`, optional `name`.

**Behavior**: writes into the SAME `source_maps`/`releases` tables Module 2's dashboard-facing
upload endpoint (`worker/modules/projects/routes.ts`) already writes into — this is an additive
second front door, not a replacement (research.md's design note). Implicitly creates the release if
it doesn't exist yet, matching Module 2's own upload endpoint's existing behavior.

**Response `201`**: `{ "id": "string" }`. **Response `413`**: file exceeds the configured maximum
size (reusing Module 2's existing limit).

## Chunked upload (`sentry-cli sourcemaps upload --release <version> <path>`)

sentry-cli packs the JavaScript files and maps into an artifact bundle, a zip file with a
`manifest.json`, and sends it in chunks named by their SHA-1.

1. `GET /api/0/organizations/{org_slug}/chunk-upload/`: chunk size (2 MiB), chunks per request (8),
   and the URL for the chunks.
2. `POST /api/0/organizations/{org_slug}/artifactbundle/assemble/` with
   `{ "checksum", "chunks", "projects", "version" }`: `{ "state", "missingChunks", "detail" }`.
   `not_found` lists the chunks to send.
3. `POST /api/0/organizations/{org_slug}/chunk-upload/`: `multipart/form-data`, each chunk in a `file`
   field with its checksum as the file name. `400` when a chunk does not match its checksum.
4. The request of step 2 again: the bundle is read, and `state` is `ok` or `error` with a `detail`.

Only the maps are stored, each under the name of the JavaScript file that refers to it. Limits: 32 MiB
for a bundle, 5 MB for a map, 500 maps. Chunks are deleted after a day.

A map keeps the `debug-id` that the manifest gives for its JavaScript file or for the map itself.
`version` is optional: without it, maps that have a debug id are stored without a release, and the
upload fails when there are none. An event finds its maps by the ids in `debug_meta.images` first, then
by `release` and file name.

## `PUT /api/0/organizations/{org_slug}/releases/{version}/`

Both `sentry-cli releases finalize <version>` (sets `date_released`) AND
`sentry-cli releases set-commits` (sends a `commits` array) target this SAME real Sentry endpoint —
confirmed directly from Sentry's own API reference, not two separate ones as originally assumed
during planning (research.md §1's correction).

**Request**: `{ "ref": "string?", "url": "string?", "dateReleased": "string?", "commits": [{ "id": "string", "message": "string?", "author_name": "string?" }]? }`.
`ref`/`url`/`dateReleased` update the release only when present (`COALESCE`, not overwritten with
null); `commits`, when present and non-empty, writes one `release_commits` row per entry — sent
directly by the client (sentry-cli's own local git access via `--auto`), NOT resolved server-side
via Module 2's GitHub App infrastructure (that infrastructure is used only for Module 2's
suspect-commit lookups, unrelated to this).

**Behavior**: idempotent — finalizing an already-finalized release just updates `date_released`
again, not an error. The response reflects the release's ACTUAL current state after the update
(not merely an echo of this one request's own body) — a `set-commits` call carrying no
`dateReleased` of its own still correctly reports whatever `dateReleased` value the release already
has.

**Response `200`**: `{ "version": "string", "dateCreated": "string", "dateReleased": "string|null" }`.

## `POST .../deploys/` (`deploys new --release <v> -e <env>`)

Records a deploy of a release to an environment.

**Request**: `{ "environment": "string", "dateFinished": "string?" }`.

**Response `201`**: `{ "id": "string", "environment": "string", "name", "url", "dateStarted", "dateFinished" }`.
`GET` on the same path lists the deploys (`deploys list`).

## `GET`/`DELETE` release list/retrieve/delete (`releases list` / `delete` / `propose-version`)

Both org- and project-scoped path variants, per research.md §1's confirmed coverage — standard
list/retrieve/delete semantics, `audit_log`-recorded for the mutating (delete) case.

## Non-goals for this contract

- No organizations feature — `{org_slug}` is accepted, never validated, never used to scope
  anything beyond what the request body's own `projects`/path's `project_slug` already specifies.
- No OAuth-style token refresh/rotation flow — tokens are generated, used until revoked, and
  revoked; no expiry/refresh mechanism in this module's scope.
