import { originalPositionFor, TraceMap } from "@jridgewell/trace-mapping";
import { parseDebugId } from "../releases/debug-id.ts";
import type { DebugImage, StackFrame } from "./types.ts";

// research.md §6 (specs/002-error-monitoring) — @jridgewell/trace-mapping's Workers-runtime
// compatibility was confirmed by tasks.md's T027 spike (running this resolution end-to-end
// against a real `vite preview` instance via the source-map upload contract test); no fallback
// hand-rolled VLQ decoder was needed.
//
// A map is found by the debug id of the file, which the SDK sends in `images` when sentry-cli has put
// one into the build (issue #234). Otherwise by the event's `release` and the path of the file.
// Frames that can't be resolved — no matching map, or a position it doesn't cover — are unchanged
// except for an explicit `resolved: false`, never dropped or left ambiguous.
export async function resolveStackTrace(
  db: D1Database,
  r2: R2Bucket,
  projectId: string,
  release: string | undefined,
  frames: StackFrame[],
  images?: DebugImage[],
): Promise<StackFrame[]> {
  const debugIdKeys = await findDebugIdKeys(db, projectId, frames, images);
  const tracerCache = new Map<string, TraceMap | null>();
  const resolved: StackFrame[] = [];

  for (const frame of frames) {
    if (!frame.filename || frame.lineno == null || frame.colno == null) {
      resolved.push({ ...frame, resolved: false });
      continue;
    }

    let tracer = tracerCache.get(frame.filename);
    if (tracer === undefined) {
      tracer = await readTracer(r2, debugIdKeys.get(frame.filename) ?? []) ??
        (release ? await loadTracer(db, r2, projectId, release, frame.filename) : null);
      tracerCache.set(frame.filename, tracer);
    }
    if (!tracer) {
      resolved.push({ ...frame, resolved: false });
      continue;
    }

    const original = originalPositionFor(tracer, { line: frame.lineno, column: frame.colno });
    if (!original.source) {
      resolved.push({ ...frame, resolved: false });
      continue;
    }

    resolved.push({
      ...frame,
      filename: original.source,
      lineno: original.line ?? frame.lineno,
      colno: original.column ?? frame.colno,
      function: original.name ?? frame.function,
      resolved: true,
    });
  }

  return resolved;
}

/** The object keys of the maps that belong to the debug id of each file, newest first. */
async function findDebugIdKeys(
  db: D1Database,
  projectId: string,
  frames: StackFrame[],
  images: DebugImage[] | undefined,
): Promise<Map<string, string[]>> {
  const keys = new Map<string, string[]>();
  if (!Array.isArray(images)) return keys;

  const idOfFile = new Map<string, string>();
  for (const image of images) {
    const debugId = parseDebugId(image?.debug_id);
    if (image?.type === "sourcemap" && image.code_file && debugId) {
      idOfFile.set(image.code_file, debugId);
    }
  }
  const idOfFrame = new Map<string, string>();
  for (const { filename, abs_path } of frames) {
    // The SDK names a file by its absolute path when the frame has one.
    const debugId = idOfFile.get(abs_path ?? "") ?? idOfFile.get(filename ?? "");
    if (filename && debugId) idOfFrame.set(filename, debugId);
  }
  if (idOfFrame.size === 0) return keys;

  const { results } = await db
    .prepare(
      `SELECT debug_id, r2_object_key FROM source_maps
       WHERE project_id = ?1 AND debug_id IN (SELECT value FROM json_each(?2))
       ORDER BY rowid DESC`,
    )
    .bind(projectId, JSON.stringify([...new Set(idOfFrame.values())]))
    .all<{ debug_id: string; r2_object_key: string }>();
  for (const [filename, debugId] of idOfFrame) {
    keys.set(
      filename,
      results.filter((row) => row.debug_id === debugId).map((row) => row.r2_object_key),
    );
  }
  return keys;
}

interface SourceMapRow {
  r2_object_key: string;
  minified_path_pattern: string;
}

// issue #142 — real `sentry-cli releases files <version> upload-sourcemaps` names artifacts with
// a `~/`-prefix (worker/modules/releases/routes.ts's `name` field defaults to "~/bundle.js"),
// Sentry's own documented convention for "relative to the release's URL, any origin". A real
// browser SDK never sends a tilde-prefixed `frame.filename` — it reports the actual full URL the
// script loaded from (e.g. "https://myapp.example.com/static/js/app.min.js"). A plain exact-string
// match between those two can never succeed, so a `~/`-prefixed pattern is matched origin-agnostically:
// strip the leading "~/" from the stored pattern and compare it against the frame filename's URL
// path (scheme+host stripped). Patterns with no `~/` prefix (the dashboard's manual-upload path,
// worker/modules/projects/routes.ts) keep the original exact-string behavior unchanged.
function matchesSourceMapPattern(pattern: string, frameFilename: string): boolean {
  if (!pattern.startsWith("~/")) {
    return pattern === frameFilename;
  }

  const patternPath = pattern.slice(2); // "~/static/js/app.min.js" -> "static/js/app.min.js"

  let framePath: string;
  try {
    framePath = new URL(frameFilename).pathname; // "https://host/static/js/app.min.js" -> "/static/js/app.min.js"
  } catch {
    // Not a well-formed absolute URL (e.g. a bare "index.js", legitimate for non-browser events) —
    // fall back to comparing it as-is so a tilde-prefixed upload can still match when the paths align.
    framePath = frameFilename;
  }
  const normalizedFramePath = framePath.startsWith("/") ? framePath.slice(1) : framePath;

  return normalizedFramePath === patternPath;
}

async function loadTracer(
  db: D1Database,
  r2: R2Bucket,
  projectId: string,
  release: string,
  minifiedPath: string,
): Promise<TraceMap | null> {
  // Fetched-then-matched-in-code rather than an exact-match SQL WHERE: the `~/` convention needs
  // path-suffix comparison after stripping scheme+host, which SQL can't express cleanly here, and
  // there are typically few source maps per release.
  const { results } = await db
    .prepare(
      `SELECT sm.r2_object_key AS r2_object_key, sm.minified_path_pattern AS minified_path_pattern
       FROM source_maps sm
       JOIN releases r ON r.id = sm.release_id
       WHERE r.project_id = ?1 AND r.version = ?2
       ORDER BY sm.rowid DESC`,
    )
    .bind(projectId, release)
    .all<SourceMapRow>();

  // A build that uploads every file also has the JavaScript file itself under this name, and its map
  // under the name with ".map" added (issue #232). The first one that is a source map is used.
  const candidates = [minifiedPath, `${withoutQuery(minifiedPath)}.map`].flatMap((path) =>
    results.filter((row) => matchesSourceMapPattern(row.minified_path_pattern, path))
  );
  return readTracer(r2, candidates.map((row) => row.r2_object_key));
}

/** The first of the objects that is a source map. */
async function readTracer(r2: R2Bucket, keys: string[]): Promise<TraceMap | null> {
  for (const key of keys) {
    const object = await r2.get(key);
    if (!object) continue;
    // issue #125 — a file that is not a source map must not fail the event. Both the JSON parse and
    // the TraceMap constructor (missing `mappings`/`sources`) can throw.
    try {
      const raw = await object.json();
      return new TraceMap(raw as ConstructorParameters<typeof TraceMap>[0]);
    } catch {
      continue;
    }
  }
  return null;
}

function withoutQuery(path: string): string {
  return path.replace(/[?#].*$/, "");
}
