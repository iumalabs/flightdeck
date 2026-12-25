export const APP_SHELL_PATH_PREFIX = "/web-app";

export const SCREENS = [
  "overview",
  "issues",
  "traces",
  "logs",
  "releases",
  "uptime",
  "feedback",
  "alerts",
  "activity",
  "settings",
  "setup",
] as const;

export type Screen = typeof SCREENS[number];

export interface ParsedPathname {
  screen: Screen;
  /** The item selected within that screen, e.g. an issue id — null on the list itself. */
  detailId: string | null;
}

// The URL is the only source of truth for what the shell shows (issues #58, #109), so reload,
// back/forward and shared links all work. Anything unrecognized falls back to Overview.
export function parsePathname(pathname: string): ParsedPathname {
  const prefix = `${APP_SHELL_PATH_PREFIX}/`;
  const [segment, idSegment] = pathname.startsWith(prefix)
    ? pathname.slice(prefix.length).split("/")
    : [];
  const screen = SCREENS.find((candidate) => candidate === segment);
  if (!screen) return { screen: "overview", detailId: null };
  if (!idSegment) return { screen, detailId: null };
  try {
    return { screen, detailId: decodeURIComponent(idSegment) };
  } catch {
    return { screen, detailId: idSegment };
  }
}

export function pathFor(screen: Screen, id?: string): string {
  if (screen === "overview") return APP_SHELL_PATH_PREFIX;
  const base = `${APP_SHELL_PATH_PREFIX}/${screen}`;
  return id ? `${base}/${encodeURIComponent(id)}` : base;
}
