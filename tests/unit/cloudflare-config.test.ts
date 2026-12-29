import { assert, assertEquals, assertThrows } from "@std/assert";
import cloudflareConfig from "../../cloudflare.config.ts";
import denoConfig from "../../deno.json" with { type: "json" };
import { DATABASE_ID } from "../support/d1.ts";

const workerFor = (mode?: string) => cloudflareConfig({ mode, isPreview: false }).worker;

function resourceNames(mode: string): string[] {
  const { name, env, triggers, domains } = workerFor(mode);
  const named = [...Object.values(env), ...triggers] as object[] as Record<string, unknown>[];
  return [
    name,
    ...domains,
    ...named.flatMap(({ name, id, worker, deadLetterQueue }) => [name, id, worker, deadLetterQueue])
      .filter((value) => typeof value === "string"),
  ];
}

Deno.test("no mode is reachable on workers.dev (constitution Principle I)", () => {
  for (const mode of ["production", "preview", "development", "test"]) {
    assertEquals(workerFor(mode).workersDev, false, mode);
  }
});

// A preview deployment once replaced the production Worker because both had the same name.
Deno.test("only production uses production's Worker, domain and data", () => {
  const production = new Set(resourceNames("production"));
  for (const mode of ["preview", "development", "test"]) {
    const names = resourceNames(mode);
    assert(names.length > 10, mode);
    assertEquals(names.filter((name) => production.has(name)), [], mode);
  }
});

Deno.test("without a mode the config is production's, and an unknown mode is refused", () => {
  assertEquals(workerFor(undefined).name, "flightdeck");
  assertThrows(() => workerFor("staging"), Error, "staging");
});

Deno.test("both Durable Object classes keep their SQLite storage", () => {
  assertEquals(
    Object.entries(workerFor("production").exports).map(([name, { storage }]) => [name, storage]),
    [["RateLimiter", "sqlite"], ["LiveTail", "sqlite"]],
  );
});

Deno.test("deployments do not require the optional and local-only secrets", () => {
  const env: Record<string, unknown> = workerFor("production").env;
  assertEquals("TELEGRAM_BOT_TOKEN" in env, false);
  assertEquals("TELEGRAM_API_URL" in env, false);
  assertEquals("GITHUB_API_URL" in env, false);
});

Deno.test("migrations and test helpers use the databases of the config", () => {
  const { tasks } = denoConfig;
  const [production, preview] = ["production", "preview"].map((mode) => workerFor(mode).env.DB.id);
  assertEquals(DATABASE_ID, workerFor("test").env.DB.id);
  assert(tasks["db:migrations:apply:remote"].includes(` ${production} `));
  assert(tasks["db:migrations:apply:preview:remote"].includes(` ${preview} `));
  assert(tasks["db:migrations:apply:local"].includes(` ${DATABASE_ID} `));
});
