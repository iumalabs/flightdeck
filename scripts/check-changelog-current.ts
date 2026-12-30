// Fails when the public /changelog page would not show the current VERSION (issue #268, and #104,
// #151 before it). The page shows its handwritten entries plus every newer release from
// CHANGELOG.md (see app/lib/changelog.ts), and release-please updates CHANGELOG.md and VERSION in
// the same pull request, so this only fails when one of them was edited by hand.

import { compareVersions, parseReleaseNotes } from "../app/lib/changelog.ts";

const VERSION_FILE = "VERSION";
const CHANGELOG_FILE = "CHANGELOG.md";
const PAGE_FILE = "app/pages/ChangelogPage.tsx";

const version = (await Deno.readTextFile(VERSION_FILE)).trim();
const notes = parseReleaseNotes(await Deno.readTextFile(CHANGELOG_FILE));
// The handwritten entries are newest first: the first `version: "..."` in the page is the newest.
const handwritten = (await Deno.readTextFile(PAGE_FILE)).match(/version:\s*"([^"]+)"/)?.[1];

const problems: string[] = [];
if (notes[0]?.version !== version) {
  problems.push(
    `::error file=${CHANGELOG_FILE}::The newest release in ${CHANGELOG_FILE} is ${
      notes[0]?.version ?? "missing"
    }, but ${VERSION_FILE} is ${version}. The public changelog page is built from ${CHANGELOG_FILE}; release-please keeps both in step, so check whether one was edited by hand.`,
  );
}
if (!handwritten) {
  problems.push(
    `::error file=${PAGE_FILE}::Could not find a handwritten entry (version: "X.Y.Z") in ${PAGE_FILE}. If its structure changed, update scripts/check-changelog-current.ts.`,
  );
} else if (compareVersions(handwritten, version) > 0) {
  problems.push(
    `::error file=${PAGE_FILE}::The newest handwritten entry in ${PAGE_FILE} is ${handwritten}, newer than ${VERSION_FILE} (${version}).`,
  );
}

if (problems.length > 0) {
  for (const p of problems) console.log(p);
  Deno.exit(1);
}
console.log(`Changelog is current: the page shows ${version}.`);
