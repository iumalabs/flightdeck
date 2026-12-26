import { strFromU8, unzipSync } from "fflate";
import { parseDebugId } from "./debug-id.ts";

export const MAX_SOURCE_MAP_BYTES = 5_000_000;
const MAX_SOURCE_MAPS = 500;
const MAX_MANIFEST_BYTES = 5_000_000;

/** A bundle that cannot be used. The message is shown to the person who runs sentry-cli. */
export class BundleError extends Error {}

export interface BundledSourceMap {
  /** The URL of the JavaScript file that the map belongs to, such as "~/assets/index.js". */
  name: string;
  debugId: string | null;
  /** Unpacks the map. Called one at a time, so that not all maps are in memory together. */
  read: () => Uint8Array;
}

interface ManifestFile {
  type?: string;
  url?: string;
  headers?: Record<string, string>;
}

function unzipFile(bundle: Uint8Array, path: string, maxBytes: number, label: string): Uint8Array {
  let tooLarge = false;
  const files = unzipSync(bundle, {
    filter: (file) => {
      if (file.name !== path) return false;
      tooLarge = file.originalSize > maxBytes;
      return !tooLarge;
    },
  });
  if (tooLarge) throw new BundleError(`${label} is larger than ${maxBytes / 1_000_000} MB`);
  if (!files[path]) throw new BundleError(`${label} is missing from the bundle`);
  return files[path];
}

// "~/" stands for any origin; the URL parser needs a real one.
const ANY_ORIGIN = "http://any-origin.invalid/";

function resolveUrl(reference: string, base: string): string | null {
  try {
    const absoluteBase = base.startsWith("~/") ? ANY_ORIGIN + base.slice(2) : base;
    const absolute = reference.startsWith("~/")
      ? ANY_ORIGIN + reference.slice(2)
      : new URL(reference, absoluteBase).href;
    return absolute.startsWith(ANY_ORIGIN) ? `~/${absolute.slice(ANY_ORIGIN.length)}` : absolute;
  } catch {
    return null;
  }
}

function header(file: ManifestFile, pattern: RegExp): string | undefined {
  return Object.entries(file.headers ?? {}).find(([name]) => pattern.test(name))?.[1];
}

/**
 * The source maps in an artifact bundle of sentry-cli: a zip file whose manifest.json gives the URL
 * and headers of every file. Each map is named after the JavaScript file that refers to it.
 */
export function readSourceMaps(bundle: Uint8Array): BundledSourceMap[] {
  let files: [string, ManifestFile][];
  try {
    const manifest = JSON.parse(
      strFromU8(unzipFile(bundle, "manifest.json", MAX_MANIFEST_BYTES, "manifest.json")),
    ) as { files?: Record<string, ManifestFile> };
    files = Object.entries(manifest.files ?? {});
  } catch (error) {
    if (error instanceof BundleError) throw error;
    throw new BundleError("The upload is not a valid artifact bundle");
  }

  const mapPaths = new Map<string, string>();
  const debugIds = new Map<string, string | null>();
  for (const [path, file] of files) {
    if (!file.url) continue;
    if (file.type === "source_map") mapPaths.set(file.url, path);
    debugIds.set(file.url, parseDebugId(header(file, /^debug-id$/i)));
  }

  const maps = new Map<string, string>();
  const referenced = new Set<string>();
  for (const [, file] of files) {
    if (file.type === "source_map" || !file.url) continue;
    const reference = header(file, /^(x-)?sourcemap$/i);
    if (!reference) continue;
    const mapUrl = mapPaths.has(reference) ? reference : resolveUrl(reference, file.url);
    if (!mapUrl || !mapPaths.has(mapUrl)) continue;
    maps.set(file.url, mapUrl);
    referenced.add(mapUrl);
  }
  // Maps uploaded without their JavaScript files.
  for (const mapUrl of mapPaths.keys()) {
    const name = mapUrl.replace(/\.map$/, "");
    if (!referenced.has(mapUrl) && !maps.has(name)) maps.set(name, mapUrl);
  }

  if (maps.size === 0) throw new BundleError("The upload contains no source maps");
  if (maps.size > MAX_SOURCE_MAPS) {
    throw new BundleError(`The upload contains more than ${MAX_SOURCE_MAPS} source maps`);
  }
  return [...maps].map(([name, mapUrl]) => ({
    name,
    debugId: debugIds.get(name) ?? debugIds.get(mapUrl) ?? null,
    read: () => unzipFile(bundle, mapPaths.get(mapUrl)!, MAX_SOURCE_MAP_BYTES, mapUrl),
  }));
}
