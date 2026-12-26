import { Buffer } from "node:buffer";
import { type APIRequestContext, expect, test } from "@playwright/test";
import { mintTestSession } from "../e2e/support/session.ts";
import { executeSql } from "../support/d1.ts";
import { getDsnKey } from "./support/dsn-key.ts";
import { CONTRACT_TEST_ACTOR, ensureContractTestActor } from "./support/seed-actor.ts";

// The real sentry-cli against the built Worker (issue #232): hand-written requests had matched our
// own reading of its protocol, while the program itself could not do anything.

const SENTRY_CLI = `${Deno.cwd()}/node_modules/.bin/sentry-cli`;

let token = "";
let cookie = "";

test.beforeAll(async ({ request }) => {
  await ensureContractTestActor();
  cookie = `fd_session=${await mintTestSession({ ...CONTRACT_TEST_ACTOR, role: "admin" })}`;
  const res = await request.post("/api/internal/v1/projects/1/api-tokens", {
    headers: { Cookie: cookie },
  });
  token = (await res.json()).token;
});

async function sentryCli(baseURL: string, args: string[], project = "1", cwd?: string) {
  const { code, stdout, stderr } = await new Deno.Command(SENTRY_CLI, {
    args,
    cwd,
    env: {
      SENTRY_URL: baseURL,
      SENTRY_AUTH_TOKEN: token,
      SENTRY_ORG: "any",
      SENTRY_PROJECT: project,
      NO_COLOR: "1",
    },
    stdout: "piped",
    stderr: "piped",
  }).output();
  const decoder = new TextDecoder();
  return { code, output: decoder.decode(stdout) + decoder.decode(stderr) };
}

const MINIFIED = `(()=>{throw new Error("x")})();\n`;

function sourceMap(name: string, padding = "") {
  return JSON.stringify({
    version: 3,
    sources: ["src/main.ts"],
    names: [name],
    mappings: "AAAAA",
    sourcesContent: [`${name}\n${padding}`],
  });
}

async function makeBuild(files: Record<string, string>): Promise<string> {
  const dir = await Deno.makeTempDir();
  await Deno.mkdir(`${dir}/assets`);
  for (const [name, contents] of Object.entries(files)) {
    await Deno.writeTextFile(`${dir}/assets/${name}`, contents);
  }
  return dir;
}

async function sendError(
  request: APIRequestContext,
  release: string | undefined,
  file: string,
  debugId?: string,
) {
  const eventId = crypto.randomUUID().replaceAll("-", "");
  const event = {
    event_id: eventId,
    release,
    // As @sentry/core sends it.
    debug_meta: debugId && {
      images: [{
        type: "sourcemap",
        code_file: `https://app.example.com/assets/${file}`,
        debug_id: debugId,
      }],
    },
    exception: {
      values: [{
        type: "Error",
        value: `sentry-cli ${eventId}`,
        stacktrace: {
          frames: [{
            filename: `https://app.example.com/assets/${file}`,
            function: "t",
            lineno: 1,
            colno: 1,
          }],
        },
      }],
    },
  };
  const response = await request.post(`/api/1/envelope?sentry_key=${await getDsnKey()}`, {
    data: `{}\n{"type":"event"}\n${JSON.stringify(event)}\n`,
  });
  expect(response.status()).toBe(200);
  const [[frame]] = await executeSql(
    `SELECT json_extract(payload, '$.exception.values[0].stacktrace.frames[0]') FROM events
     WHERE sdk_event_id = '${eventId}'`,
  );
  return JSON.parse(frame as string) as {
    filename: string;
    context_line: string;
    resolved: boolean;
  };
}

test("sourcemaps upload resolves stack frames, with and without a sourceMappingURL", async ({ request, baseURL }) => {
  const version = `cli-${crypto.randomUUID()}`;
  const dir = await makeBuild({
    "linked-a1.js": `${MINIFIED}//# sourceMappingURL=maps-elsewhere.map\n`,
    "maps-elsewhere.map": sourceMap("linked"),
    // Vite's "hidden" maps: the file does not mention its map.
    "hidden-b2.js": MINIFIED,
    "hidden-b2.js.map": sourceMap("hidden"),
  });

  const upload = await sentryCli(baseURL!, ["sourcemaps", "upload", "--release", version, dir]);
  expect(upload.output).toContain("File processing complete");
  expect(upload.code).toBe(0);

  for (const [file, name] of [["linked-a1.js", "linked"], ["hidden-b2.js", "hidden"]]) {
    const frame = await sendError(request, version, file);
    expect(frame).toMatchObject({ resolved: true, context_line: name });
    expect(frame.filename).toContain("src/main.ts");
  }

  // The same build again, then a changed one: one map per file, the newest wins.
  expect((await sentryCli(baseURL!, ["sourcemaps", "upload", "--release", version, dir])).code)
    .toBe(0);
  await Deno.writeTextFile(`${dir}/assets/hidden-b2.js.map`, sourceMap("changed"));
  expect((await sentryCli(baseURL!, ["sourcemaps", "upload", "--release", version, dir])).code)
    .toBe(0);
  expect((await sendError(request, version, "hidden-b2.js")).context_line).toBe("changed");
  const [[count]] = await executeSql(
    `SELECT COUNT(*) FROM source_maps s JOIN releases r ON r.id = s.release_id
     WHERE r.version = '${version}'`,
  );
  expect(count).toBe(2);
});

test("sourcemaps upload sends a large bundle in several chunks", async ({ request, baseURL }) => {
  const version = `cli-large-${crypto.randomUUID()}`;
  // Random text, so that compression cannot make it small.
  const random = () =>
    Array.from({ length: 60 }, () => crypto.getRandomValues(new Uint8Array(48_000)).toBase64())
      .join("");
  const dir = await makeBuild({
    "one.js": MINIFIED,
    "one.js.map": sourceMap("one", random()),
    "two.js": MINIFIED,
    "two.js.map": sourceMap("two", random()),
  });
  const upload = await sentryCli(baseURL!, ["sourcemaps", "upload", "--release", version, dir]);
  expect(upload.output).toContain("File processing complete");
  expect((await sendError(request, version, "two.js")).context_line).toBe("two");
});

test("sourcemaps upload explains why it failed", async ({ baseURL }) => {
  const version = `cli-failed-${crypto.randomUUID()}`;
  const upload = async (files: Record<string, string>, args = ["--release", version]) => {
    const result = await sentryCli(baseURL!, [
      "sourcemaps",
      "upload",
      ...args,
      await makeBuild(files),
    ]);
    expect(result.code).not.toBe(0);
    return result.output;
  };
  expect(await upload({ "a.js": MINIFIED })).toContain("contains no source maps");
  expect(await upload({ "a.js": MINIFIED, "a.js.map": sourceMap("a", "x".repeat(5_000_001)) }))
    .toContain("~/assets/a.js.map is larger than 5 MB");

  // Without a release and any debug id, sentry-cli itself refuses. Here only the map has none.
  const withId = `${MINIFIED}//# debugId=${crypto.randomUUID()}\n`;
  expect(await upload({ "a.js": withId, "a.css": "a{}", "a.css.map": sourceMap("a") }, []))
    .toContain("The source maps have no debug ids");
});

test("injected debug ids find the map without a release", async ({ request, baseURL }) => {
  const id = crypto.randomUUID();
  // The debug id depends on the contents, so they differ from every other run.
  const build = async (name: string) => {
    const dir = await makeBuild({
      "app.js": `/*${id} ${name}*/${MINIFIED}`,
      "app.js.map": sourceMap(name),
      "app.css": "a{}",
      "app.css.map": sourceMap("css"),
    });
    expect((await sentryCli(baseURL!, ["sourcemaps", "inject", dir])).code).toBe(0);
    const [, debugId] = (await Deno.readTextFile(`${dir}/assets/app.js`)).match(
      /debugId=([0-9a-f-]{36})/,
    )!;
    return { dir, debugId };
  };
  const [first, second] = [await build("first"), await build("second")];
  for (const { dir } of [first, second, second]) {
    const upload = await sentryCli(baseURL!, ["sourcemaps", "upload", dir]);
    expect(upload.code, upload.output).toBe(0);
  }
  const rows = await executeSql(
    `SELECT debug_id, release_id FROM source_maps
     WHERE debug_id IN ('${first.debugId}', '${second.debugId}') ORDER BY rowid`,
  );
  expect(rows).toEqual([[first.debugId, null], [second.debugId, null]]);

  // Both builds have a file of the same name. The file may be served from another path.
  expect(await sendError(request, undefined, "moved.js", first.debugId))
    .toMatchObject({ resolved: true, context_line: "first" });
  expect((await sendError(request, "unknown", "app.js", second.debugId)).context_line).toBe(
    "second",
  );
  expect((await sendError(request, undefined, "app.js")).resolved).toBe(false);

  // With a release, both ways work.
  const version = `cli-injected-${id}`;
  const withRelease = ["sourcemaps", "upload", "--release", version, first.dir];
  expect((await sentryCli(baseURL!, withRelease)).code).toBe(0);
  expect((await sendError(request, version, "app.js")).context_line).toBe("first");
  expect((await sendError(request, undefined, "app.js", first.debugId)).context_line).toBe("first");
});

test("releases new, finalize, set-commits, list and deploys new succeed", async ({ baseURL }) => {
  const version = `cli-release-${crypto.randomUUID()}`;
  const repo = await Deno.makeTempDir();
  for (
    const args of [
      ["init", "-q"],
      ["remote", "add", "origin", "https://github.com/example/app.git"],
      [
        "-c",
        "user.name=Ann",
        "-c",
        "user.email=ann@example.com",
        "-c",
        "commit.gpgsign=false",
        "commit",
        "-q",
        "--allow-empty",
        "-m",
        "Fix the button",
      ],
    ]
  ) {
    expect((await new Deno.Command("git", { args, cwd: repo }).output()).success).toBe(true);
  }

  for (
    const args of [
      ["releases", "new", version],
      ["releases", "set-commits", version, "--local"],
      ["releases", "finalize", version],
      ["releases", "info", version],
      ["deploys", "new", "--release", version, "-e", "production"],
    ]
  ) {
    const result = await sentryCli(baseURL!, args, "1", repo);
    expect(result.code, `${args.join(" ")}: ${result.output}`).toBe(0);
  }
  expect((await sentryCli(baseURL!, ["releases", "list", "--raw"])).output).toContain(version);
  expect((await sentryCli(baseURL!, ["deploys", "list", "--release", version])).output)
    .toContain("production");

  const [[released, message, author, environment]] = await executeSql(
    `SELECT r.date_released, c.message, c.author, d.environment FROM releases r
     JOIN release_commits c ON c.release_id = r.id JOIN deploys d ON d.release_id = r.id
     WHERE r.version = '${version}'`,
  );
  expect(released).not.toBeNull();
  expect([(message as string).trim(), author, environment]).toEqual([
    "Fix the button",
    "Ann",
    "production",
  ]);
});

test("a token uploads to its own project only", async ({ request, baseURL }) => {
  const dir = await makeBuild({ "a.js": MINIFIED, "a.js.map": sourceMap("a") });
  const version = `cli-other-${crypto.randomUUID()}`;
  const other = ["sourcemaps", "upload", "--release", version, dir];
  expect((await sentryCli(baseURL!, other, "2")).code).not.toBe(0);
  expect(await executeSql(`SELECT id FROM releases WHERE version = '${version}'`)).toEqual([]);

  const url = "/api/0/organizations/any/chunk-upload/";
  expect((await request.get(url)).status()).toBe(403);
  const badChunk = await request.post(url, {
    headers: { Authorization: `Bearer ${token}` },
    multipart: {
      file: {
        name: "../../2/chunk",
        mimeType: "application/octet-stream",
        buffer: Buffer.from("x"),
      },
    },
  });
  expect(badChunk.status()).toBe(400);
});
