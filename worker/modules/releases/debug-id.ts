// A debug id names one build of one JavaScript file. sentry-cli and the bundler plugins of Sentry put
// the same id into the file and its map, and the SDK sends it with every error (issue #234).

/** A debug id in the form it is stored in, or null when the value is not one. */
export function parseDebugId(value: unknown): string | null {
  return typeof value === "string" && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value)
    ? value.toLowerCase()
    : null;
}
