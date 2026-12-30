// Release notes for the public /changelog page (issue #268). The handwritten entries in
// app/pages/ChangelogPage.tsx stopped being updated three times (#104, #151, #268), so every
// release newer than the newest handwritten entry is read from CHANGELOG.md, which release-please
// writes in the same pull request that bumps VERSION. The page can therefore not fall behind.
// Plain functions with no imports: vite.config.ts, the page, a CI script and unit tests all use it.

export type ChangelogTag = "added" | "fixed" | "changed";

export interface ReleaseNote {
  version: string;
  /** "29 Dec 2026", the format of the handwritten entries. */
  date: string;
  /** "major", "minor" or "patch", by the part of the version that changed. */
  channel: string;
  items: { tag: ChangelogTag; text: string }[];
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

// release-please's section headings for Conventional Commit types. Other sections are skipped.
const SECTION_TAGS: Record<string, ChangelogTag> = {
  "Features": "added",
  "Bug Fixes": "fixed",
  "Performance Improvements": "changed",
  "Reverts": "changed",
};

type Semver = [number, number, number];

export function parseSemver(version: string): Semver {
  const m = version.trim().match(/^(\d+)\.(\d+)\.(\d+)/);
  if (!m) throw new Error(`Not a semver-shaped version: "${version}"`);
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

/** Negative when a is older than b, positive when newer, 0 when equal. */
export function compareVersions(a: string, b: string): number {
  const x = parseSemver(a);
  const y = parseSemver(b);
  for (let i = 0; i < 3; i++) {
    if (x[i] !== y[i]) return x[i] - y[i];
  }
  return 0;
}

function formatDate(iso: string): string {
  const [y, m, d] = iso.split("-").map(Number);
  return `${d} ${MONTHS[m - 1]} ${y}`;
}

function channelOf(version: string, previous: string | undefined): string {
  if (!previous) return "minor";
  const v = parseSemver(version);
  const p = parseSemver(previous);
  if (v[0] !== p[0]) return "major";
  if (v[1] !== p[1]) return "minor";
  return "patch";
}

// "* **issues:** create a GitHub issue ([#266](…)) ([30e9516](…))" → "Create a GitHub issue."
function itemText(line: string): string {
  let text = line.replace(/^\*\s+/, "")
    .replace(/^\*\*[^*]+:\*\*\s*/, "")
    .replace(/(\s*\(\[[^\]]*\]\([^)]*\)\))+\s*$/, "")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .trim();
  text = text.charAt(0).toUpperCase() + text.slice(1);
  return /[.!?]$/.test(text) ? text : `${text}.`;
}

/** Reads release-please's CHANGELOG.md, newest release first. */
export function parseReleaseNotes(markdown: string): ReleaseNote[] {
  const notes: Omit<ReleaseNote, "channel">[] = [];
  let current: Omit<ReleaseNote, "channel"> | undefined;
  let tag: ChangelogTag | undefined;

  for (const line of markdown.split("\n")) {
    const release = line.match(
      /^##\s+\[?(\d+\.\d+\.\d+)\]?(?:\([^)]*\))?\s+\((\d{4}-\d{2}-\d{2})\)/,
    );
    if (release) {
      current = { version: release[1], date: formatDate(release[2]), items: [] };
      notes.push(current);
      tag = undefined;
      continue;
    }
    const section = line.match(/^###\s+(.+?)\s*$/);
    if (section) {
      tag = SECTION_TAGS[section[1]];
      continue;
    }
    if (current && tag && /^\*\s+/.test(line)) {
      current.items.push({ tag, text: itemText(line) });
    }
  }

  return notes.map((note, i) => ({
    ...note,
    channel: channelOf(note.version, notes[i + 1]?.version),
    // A release with no feature or fix still ran, and the page should still show its version.
    items: note.items.length > 0 ? note.items : [{ tag: "changed", text: "Maintenance release." }],
  }));
}

/** The releases newer than `newestHandwritten`, which the page shows above its own entries. */
export function releasesAfter(notes: ReleaseNote[], newestHandwritten: string): ReleaseNote[] {
  return notes.filter((n) => compareVersions(n.version, newestHandwritten) > 0);
}
