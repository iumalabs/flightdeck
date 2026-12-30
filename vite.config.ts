import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { cloudflare } from "@cloudflare/vite-plugin";
import { parseReleaseNotes } from "./app/lib/changelog.ts";

// issues/25 — read once at build time, not shipped as a runtime fetch, so the sidebar version
// label stays correct across releases without a manual edit (release-please is what keeps this
// file itself in sync, per release-please-config.json's version-file).
const APP_VERSION = Deno.readTextFileSync(new URL("./VERSION", import.meta.url)).trim();

// Issue #268 — the public /changelog page shows the releases that release-please records here, so
// it cannot fall behind VERSION again. See app/lib/changelog.ts.
const RELEASE_NOTES = parseReleaseNotes(
  Deno.readTextFileSync(new URL("./CHANGELOG.md", import.meta.url)),
);

// The root has to be this directory: the Cloudflare plugin looks for cloudflare.config.ts there, and
// without it silently builds the pages alone, with no Worker.
export default defineConfig({
  publicDir: "app/public",
  plugins: [react(), cloudflare()],
  build: {
    // The Cloudflare plugin registers module hooks to load its config, and Deno cannot load the CSS
    // minifier's native addon while they are active. Costs about 1 kB after compression.
    cssMinify: false,
  },
  define: {
    __APP_VERSION__: JSON.stringify(APP_VERSION),
    __RELEASE_NOTES__: JSON.stringify(RELEASE_NOTES),
  },
});
