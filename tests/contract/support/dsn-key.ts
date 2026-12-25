import { executeSql } from "../../support/d1.ts";

// Looks up the "demo" project's DSN key straight out of the local preview D1 instance rather than
// hardcoding it — no public endpoint exposes this (by design, it's only ever surfaced inside the
// authenticated app shell). Contract tests run against a local Worker whose D1 state
// this suite controls, so reading it directly out of band is acceptable here — see quickstart.md's
// manual lookup command for the equivalent human step. Memoized since the lookup shells out to
// cf and every test in a suite needs the same key.
let dsnKeyPromise: Promise<string> | null = null;

export function getDsnKey(): Promise<string> {
  if (!dsnKeyPromise) dsnKeyPromise = lookupDsnKey();
  return dsnKeyPromise;
}

async function lookupDsnKey(): Promise<string> {
  // migration 0009: `projects.id` is now an INTEGER PRIMARY KEY; the demo project seeded by that
  // migration's INSERT is deterministically id 1 (the first row of a fresh table).
  const [row] = await executeSql("SELECT dsn_public_key FROM projects WHERE id=1");
  if (!row?.[0]) {
    throw new Error("demo project has no dsn_public_key — has migration 0002 been applied?");
  }
  return String(row[0]);
}
