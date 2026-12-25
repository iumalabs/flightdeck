import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir: "./tests/e2e",
  // Tests also write to the local D1 file from outside the Worker, and parallel ones hit SQLITE_BUSY.
  workers: 1,
  fullyParallel: true,
  // "list" for local/CI console output; the HTML report is only written to disk (never
  // auto-opened, including locally) so CI has something to upload as an artifact for a failed
  // run's trace/screenshots.
  reporter: [["list"], ["html", { open: "never" }]],
  use: {
    baseURL: "http://127.0.0.1:8787",
  },
  webServer: {
    // The built Worker and pages, served as in production. The "test" mode takes its secrets from .dev.vars.test.
    command:
      "deno run -A npm:vite build --mode test && deno run -A npm:vite preview --mode test --host 127.0.0.1 --strictPort --port 8787",
    port: 8787,
    reuseExistingServer: !Deno.env.get("CI"),
    timeout: 60_000,
  },
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"] } },
  ],
});
