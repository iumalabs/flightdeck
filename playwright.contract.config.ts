import { defineConfig } from "@playwright/test";

// Separate from playwright.config.ts (which targets tests/e2e) because these tests hit the public
// ingest endpoint and the sessionAuth-gated source-map upload endpoint directly via
// request.post()/get(), not a browser — no `devices`/browser project needed, and a distinct port
// avoids colliding with an e2e run against the same preview D1. Secrets come from .dev.vars.test.
export default defineConfig({
  testDir: "./tests/contract",
  fullyParallel: false,
  // All specs share one DSN key's rate-limit window (see zz-rate-limit.spec.ts) — a single worker
  // guarantees deterministic file-by-file execution instead of relying on directory listing order.
  workers: 1,
  reporter: [["list"]],
  use: {
    baseURL: "http://127.0.0.1:8788",
  },
  webServer: {
    command:
      "deno run -A npm:vite build --mode test && deno run -A npm:vite preview --mode test --host 127.0.0.1 --strictPort --port 8788",
    port: 8788,
    reuseExistingServer: !Deno.env.get("CI"),
    timeout: 60_000,
  },
});
