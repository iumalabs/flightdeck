const DEFAULT_PATH = "/web-app/";

// Where /login sends the user afterwards. Only pages of the app shell on this origin are accepted:
// anything else would make /login an open redirect.
export function safeNextPath(next: string | undefined): string {
  if (!next) return DEFAULT_PATH;
  const origin = "https://flightdeck.invalid";
  try {
    const url = new URL(next, origin);
    if (url.origin !== origin || !url.pathname.startsWith(DEFAULT_PATH)) return DEFAULT_PATH;
    return url.pathname + url.search;
  } catch {
    return DEFAULT_PATH;
  }
}
