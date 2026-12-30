import { assertEquals } from "@std/assert";
import { compareVersions, parseReleaseNotes, releasesAfter } from "../../app/lib/changelog.ts";

const SAMPLE = `# Changelog

## [0.24.0](https://github.com/iumalabs/flightdeck/compare/v0.23.0...v0.24.0) (2026-12-29)


### Features

* **issues:** create a GitHub issue from FlightDeck and link to it ([#266](https://github.com/iumalabs/flightdeck/issues/266)) ([30e9516](https://github.com/iumalabs/flightdeck/commit/30e9516))

## [0.16.2](https://github.com/iumalabs/flightdeck/compare/v0.16.1...v0.16.2) (2026-12-19)


### Bug Fixes

* **ingest:** stop counting session updates as new sessions ([#178](https://github.com/iumalabs/flightdeck/issues/178)) ([4ee0435](https://github.com/iumalabs/flightdeck/commit/4ee0435))
* verify control-plane request origin, send security headers ([#161](https://github.com/iumalabs/flightdeck/issues/161)) ([b4c4f9b](https://github.com/iumalabs/flightdeck/commit/b4c4f9b))

### Miscellaneous Chores

* bump something internal

## [0.16.1](https://github.com/iumalabs/flightdeck/compare/v0.16.0...v0.16.1) (2026-12-18)


### Miscellaneous Chores

* release 0.16.1

## 0.16.0 (2026-12-01)


### Features

* first release
`;

Deno.test("parseReleaseNotes reads versions, dates and items, newest first", () => {
  const notes = parseReleaseNotes(SAMPLE);
  assertEquals(notes.map((n) => n.version), ["0.24.0", "0.16.2", "0.16.1", "0.16.0"]);
  assertEquals(notes[0].date, "29 Dec 2026");
  assertEquals(notes[0].items, [
    { tag: "added", text: "Create a GitHub issue from FlightDeck and link to it." },
  ]);
});

Deno.test("parseReleaseNotes maps sections to tags and skips chores", () => {
  assertEquals(parseReleaseNotes(SAMPLE)[1].items, [
    { tag: "fixed", text: "Stop counting session updates as new sessions." },
    { tag: "fixed", text: "Verify control-plane request origin, send security headers." },
  ]);
});

Deno.test("parseReleaseNotes keeps a release without features or fixes", () => {
  assertEquals(parseReleaseNotes(SAMPLE)[2].items, [
    { tag: "changed", text: "Maintenance release." },
  ]);
});

Deno.test("parseReleaseNotes names the channel by the part of the version that changed", () => {
  assertEquals(parseReleaseNotes(SAMPLE).map((n) => n.channel), [
    "minor",
    "patch",
    "patch",
    "minor",
  ]);
});

Deno.test("releasesAfter keeps only releases newer than the newest handwritten entry", () => {
  const notes = parseReleaseNotes(SAMPLE);
  assertEquals(releasesAfter(notes, "0.16.1").map((n) => n.version), ["0.24.0", "0.16.2"]);
  assertEquals(releasesAfter(notes, "0.24.0"), []);
});

Deno.test("compareVersions compares numerically, not as text", () => {
  assertEquals(compareVersions("0.10.0", "0.9.9") > 0, true);
  assertEquals(compareVersions("1.0.0", "1.0.0"), 0);
});

Deno.test("the real CHANGELOG.md starts at the current VERSION", async () => {
  const version = (await Deno.readTextFile("VERSION")).trim();
  const notes = parseReleaseNotes(await Deno.readTextFile("CHANGELOG.md"));
  assertEquals(notes[0].version, version);
  for (const note of notes) assertEquals(note.items.length > 0, true);
});
