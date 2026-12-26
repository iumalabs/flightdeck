import {
  originalPositionFor,
  sourceContentFor,
  TraceMap,
  traceSegment,
} from "@jridgewell/trace-mapping";
import { parseDebugId } from "../releases/debug-id.ts";
import { calledName, functionName, lineOfFrame, linesAroundFrame } from "./source-text.ts";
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
  const sourceCache = new Map<string, string[] | undefined>();
  const resolved: StackFrame[] = [];
  // The function that the previous frame calls: frames are listed from the outermost one inwards.
  let nextCalled: string | undefined;

  for (const frame of frames) {
    const called = nextCalled;
    nextCalled = undefined;
    const { filename, lineno, colno } = frame;
    // The lookup throws for a position that cannot exist.
    if (!filename || !isIntegerFrom(1, lineno) || !isIntegerFrom(0, colno)) {
      resolved.push({ ...frame, resolved: false });
      continue;
    }

    let tracer = tracerCache.get(filename);
    if (tracer === undefined) {
      tracer = await readTracer(r2, debugIdKeys.get(filename) ?? []) ??
        (release ? await loadTracer(db, r2, projectId, release, filename) : null);
      tracerCache.set(filename, tracer);
    }
    if (!tracer) {
      resolved.push({ ...frame, resolved: false });
      continue;
    }

    const original = originalPositionFor(tracer, {
      line: lineno,
      column: mappedColumn(tracer, lineno, colno),
    });
    if (!original.source) {
      resolved.push({ ...frame, resolved: false });
      continue;
    }

    // Two maps can have different files of the same name.
    const sourceKey = `${filename}\n${original.source}`;
    let lines = sourceCache.get(sourceKey);
    if (!sourceCache.has(sourceKey)) {
      lines = sourceContentFor(tracer, original.source)?.split(/\r?\n/);
      sourceCache.set(sourceKey, lines);
    }
    nextCalled = (lines && calledName(lines, original.line, original.column)) ??
      original.name ?? undefined;

    // To a browser SDK the whole bundle is the app (issue #246).
    const in_app = isLibrary(original.source) ? false : frame.in_app;
    resolved.push({
      ...frame,
      filename: original.source,
      lineno: original.line,
      colno: original.column + 1,
      function: lines
        ? functionName(lines, original.line, called, frame.function)
        : called ?? frame.function,
      // Those that an SDK sends are of the minified file.
      context_line: lines && lineOfFrame(lines, original.line, original.column),
      pre_context: undefined,
      post_context: undefined,
      // Stored with every event, so only for the app itself.
      ...(lines && in_app !== false && linesAroundFrame(lines, original.line)),
      in_app,
      resolved: true,
    });
  }

  return resolved;
}

/**
 * The column to look up for a position in a stack frame. Columns count from 0 in a source map and from
 * 1 in a stack frame (issue #241).
 */
function mappedColumn(tracer: TraceMap, lineno: number, colno: number): number {
  const column = Math.max(colno - 1, 0);
  const isMapped = (at: number) => traceSegment(tracer, lineno - 1, at)?.[0] === at;
  // For a function that the bundler has put in place of its call, `function(){…}(arg)`, browsers
  // report the last "(". It has no mapping of its own: the one before it is the end of the function,
  // the one after it is the call.
  return !isMapped(column) && isMapped(column + 1) ? column + 1 : column;
}

function isLibrary(source: string): boolean {
  return /(^|[\\/])node_modules[\\/]/.test(source);
}

function isIntegerFrom(min: number, value: unknown): value is number {
  return Number.isInteger(value) && (value as number) >= min;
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
