import { assertEquals, assertThrows } from "@std/assert";
import { strFromU8, strToU8, zipSync } from "fflate";
import { BundleError, readSourceMaps } from "../../worker/modules/releases/source-bundle.ts";

type File = { type: string; url: string; headers?: Record<string, string>; contents?: string };

function bundle(files: Record<string, File>): Uint8Array {
  const manifest = Object.fromEntries(
    Object.entries(files).map(([path, { contents: _, ...file }]) => [path, file]),
  );
  return zipSync({
    "manifest.json": strToU8(JSON.stringify({ files: manifest })),
    ...Object.fromEntries(
      Object.entries(files).map(([path, f]) => [path, strToU8(f.contents ?? "")]),
    ),
  });
}

const js = (url: string, sourcemap?: string): File => ({
  type: "minified_source",
  url,
  headers: sourcemap ? { Sourcemap: sourcemap } : {},
});
const map = (url: string, contents = "{}"): File => ({ type: "source_map", url, contents });

Deno.test("a map is named after the JavaScript file that refers to it", () => {
  const maps = readSourceMaps(bundle({
    a: js("~/assets/a.js", "~/maps/1.map"),
    b: js("~/assets/b.js", "../maps/2.map"),
    c: js("https://cdn.example.com/c.js", "c.js.map"),
    1: map("~/maps/1.map", "one"),
    2: map("~/maps/2.map", "two"),
    3: map("https://cdn.example.com/c.js.map", "three"),
  }));
  assertEquals(maps.map((m) => [m.name, strFromU8(m.read())]), [
    ["~/assets/a.js", "one"],
    ["~/assets/b.js", "two"],
    ["https://cdn.example.com/c.js", "three"],
  ]);
});

Deno.test("a map that no file refers to is named after itself without .map", () => {
  const maps = readSourceMaps(bundle({ a: map("~/assets/a.js.map") }));
  assertEquals(maps.map((m) => m.name), ["~/assets/a.js"]);
});

Deno.test("the debug id comes from the JavaScript file, or else from its map", () => {
  const [one, two, three] = ["1", "2", "3"].map((n) =>
    `${n.repeat(8)}-aaaa-4aaa-8aaa-aaaaaaaaaaaa`
  );
  const withId = (file: File, id: string) => ({
    ...file,
    headers: { ...file.headers, "debug-id": id },
  });
  const maps = readSourceMaps(bundle({
    a: withId(js("~/a.js", "a.js.map"), one.toUpperCase()),
    b: js("~/b.js", "b.js.map"),
    1: map("~/a.js.map"),
    2: withId(map("~/b.js.map"), two),
    3: withId(map("~/c.js.map"), three),
    4: withId(map("~/d.js.map"), "../../2/other"),
  }));
  assertEquals(maps.map((m) => [m.name, m.debugId]), [
    ["~/a.js", one],
    ["~/b.js", two],
    ["~/c.js", three],
    ["~/d.js", null],
  ]);
});

Deno.test("bundles without a usable map are rejected", () => {
  assertThrows(() => readSourceMaps(strToU8("not a zip")), BundleError, "not a valid");
  assertThrows(() => readSourceMaps(zipSync({})), BundleError, "manifest.json is missing");
  assertThrows(
    () => readSourceMaps(bundle({ a: js("~/a.js", "a.js.map") })),
    BundleError,
    "no source maps",
  );
  const many = Object.fromEntries(
    Array.from({ length: 501 }, (_, i) => [`${i}`, map(`~/${i}.js.map`)]),
  );
  assertThrows(() => readSourceMaps(bundle(many)), BundleError, "more than 500");
});

Deno.test("a map that is too large once unpacked is rejected before it is unpacked", () => {
  const [large] = readSourceMaps(bundle({ a: map("~/a.js.map", " ".repeat(5_000_001)) }));
  assertThrows(() => large.read(), BundleError, "~/a.js.map is larger than 5 MB");
});
