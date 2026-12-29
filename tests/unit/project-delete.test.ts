import { assertEquals, assertNotEquals } from "@std/assert";
import { DatabaseSync } from "node:sqlite";
import { deleteProject } from "../../worker/modules/projects/delete.ts";
import { insertProject } from "../../worker/modules/projects/routes.ts";

type Row = Record<string, unknown>;

function setUp() {
  const sqlite = new DatabaseSync(":memory:"); // enforces foreign keys, like D1
  const migrations = new URL("../../worker/db/migrations/", import.meta.url);
  const files = [...Deno.readDirSync(migrations)].map((entry) => entry.name).sort();
  for (const file of files) sqlite.exec(Deno.readTextFileSync(new URL(file, migrations)));
  sqlite.exec("INSERT INTO users (sub, email, idp) VALUES ('u', 'u@example.com', 'test')");

  const bind = (sql: string) => (...args: string[]) => ({
    first: () => Promise.resolve(sqlite.prepare(sql).get(...args) ?? null),
    run: () => Promise.resolve(sqlite.prepare(sql).run(...args)),
  });
  const db = {
    prepare: (sql: string) => ({ bind: bind(sql) }),
    batch: async (statements: { run: () => Promise<unknown> }[]) => {
      for (const statement of statements) await statement.run();
    },
  } as unknown as D1Database;

  // Two objects per page, to exercise paging.
  const bucket = (keys: Set<string>) =>
    ({
      list: ({ prefix }: { prefix: string }) => {
        const found = [...keys].filter((key) => key.startsWith(prefix));
        return Promise.resolve({
          objects: found.slice(0, 2).map((key) => ({ key })),
          truncated: found.length > 2,
          cursor: "next",
        });
      },
      delete: (gone: string[]) => Promise.resolve(gone.forEach((key) => keys.delete(key))),
    }) as unknown as R2Bucket;
  const logs = new Set(["2/a", "2/b", "2/c", "20/a", "1/a"]);
  const sourceMaps = new Set(["2/1.0/a", "1/1.0/a"]);

  return {
    sqlite,
    logs,
    sourceMaps,
    env: {
      DB: db,
      LOGS: bucket(logs),
      SOURCE_MAPS: bucket(sourceMaps),
      CF_ACCOUNT_ID: "account",
      CLOUDFLARE_R2_ADMIN_TOKEN: "admin",
    },
  };
}

// One row in every table that belongs to a project, directly or through a parent.
function seed(sqlite: DatabaseSync, project: number) {
  sqlite.exec(`
    INSERT INTO releases (id, project_id, version) VALUES ('r${project}', ${project}, '1.0');
    INSERT INTO source_maps (id, project_id, release_id, minified_path_pattern, r2_object_key)
      VALUES ('m${project}', ${project}, 'r${project}', '~/a.js', '${project}/1.0/a');
    INSERT INTO release_health (project_id, release_id, environment, date)
      VALUES (${project}, 'r${project}', 'production', '2026-12-19');
    INSERT INTO release_health_users (project_id, release_id, environment, date, did)
      VALUES (${project}, 'r${project}', 'production', '2026-12-19', 'd');
    INSERT INTO release_commits (id, release_id, sha) VALUES ('rc${project}', 'r${project}', 'abc');
    INSERT INTO deploys (id, release_id, environment) VALUES ('d${project}', 'r${project}', 'production');
    INSERT INTO issues (id, project_id, fingerprint, title, status, resolved_release_id)
      VALUES ('i${project}', ${project}, 'f', 'Boom', 'resolved', 'r${project}');
    INSERT INTO github_issues (issue_id, owner, repo, number) VALUES ('i${project}', 'o', 'r', 1);
    INSERT INTO events (id, issue_id, project_id, sdk_event_id, payload)
      VALUES ('e${project}', 'i${project}', ${project}, 'e', '{}');
    INSERT INTO feedback (id, project_id, issue_id, message, source)
      VALUES ('fb${project}', ${project}, 'i${project}', 'Hi', 'sdk');
    INSERT INTO crashed_sessions (project_id, sid) VALUES (${project}, 's');
    INSERT INTO checks (id, project_id, name, type, target, interval_seconds)
      VALUES ('c${project}', ${project}, 'Root', 'http', 'https://example.com', 60);
    INSERT INTO check_runs (id, check_id, trigger, succeeded)
      VALUES ('cr${project}', 'c${project}', 'scheduled', 1);
    INSERT INTO incidents (id, check_id) VALUES ('in${project}', 'c${project}');
    INSERT INTO log_batches (id, project_id, r2_object_key, started_at, ended_at, record_count, levels_present)
      VALUES ('l${project}', ${project}, '${project}/a', '2026-12-19', '2026-12-19', 1, 'info');
    INSERT INTO log_batches_fts (search_text, batch_id) VALUES ('text', 'l${project}');
    INSERT INTO log_batch_traces (batch_id, trace_id) VALUES ('l${project}', 't');
    INSERT INTO api_tokens (id, project_id, token_hash, created_by)
      VALUES ('a${project}', ${project}, 'h', 'u');
    INSERT INTO log_export_tokens (project_id, token_id, bucket_name)
      VALUES (${project}, 'token', 'bucket');
    INSERT INTO repository_connections (project_id, owner, repo, installation_id)
      VALUES (${project}, 'o', 'r', '1');
    INSERT INTO telegram_chats (project_id, chat_id, title) VALUES (${project}, '1', 'Chat');
    INSERT INTO transactions
        (id, project_id, trace_id, sdk_event_id, name, duration_ms, start_timestamp, started_at, spans_json)
      VALUES ('t${project}', ${project}, 't', 't', 'GET /', 1, 1, '2026-12-19', '[]');
    INSERT INTO span_batches (id, project_id, trace_id, segment_id, spans_json)
      VALUES ('b${project}', ${project}, 't', 't', '[]');
  `);
}

function tableNames(sqlite: DatabaseSync): string[] {
  return sqlite.prepare(
    `SELECT name FROM sqlite_master WHERE type = 'table'
     AND name NOT LIKE 'log_batches_fts_%' AND name NOT IN ('users', 'audit_log')`,
  ).all().map((row) => (row as Row).name as string);
}

async function withTokenApi<T>(status: number, run: () => Promise<T>): Promise<T> {
  const realFetch = globalThis.fetch;
  globalThis.fetch = () => Promise.resolve(new Response(null, { status }));
  try {
    return await run();
  } finally {
    globalThis.fetch = realFetch;
  }
}

Deno.test("deleting a project removes everything it owns and nothing of another project (issue #150)", async () => {
  const { sqlite, logs, sourceMaps, env } = setUp();
  assertEquals((await insertProject(env.DB, "Second"))?.id, "2");
  seed(sqlite, 1);
  const tables = tableNames(sqlite);
  const contents = (): [string, Row[]][] =>
    tables.map((table) => [table, sqlite.prepare(`SELECT * FROM ${table}`).all() as Row[]]);
  const before = contents();
  for (const [table, rows] of before) {
    assertNotEquals(rows.length, 0, `seed() has no row for ${table}`);
  }
  seed(sqlite, 2);

  assertEquals(await withTokenApi(200, () => deleteProject(env, "2", "u")), "deleted");

  assertEquals(
    contents(),
    before.map(([table, rows]) => [
      table,
      table === "projects" ? rows.filter((row) => row.id !== 2) : rows,
    ]),
  );
  assertEquals([...logs], ["20/a", "1/a"]);
  assertEquals([...sourceMaps], ["1/1.0/a"]);
  assertEquals(
    sqlite.prepare("SELECT actor_sub, action, before_json FROM audit_log").all().map((row) => ({
      ...row,
    })),
    [{
      actor_sub: "u",
      action: "project.delete",
      before_json: '{"projectId":"2","name":"Second"}',
    }],
  );
  assertEquals(await deleteProject(env, "2", "u"), "not-found");
  // A reused id would inherit the deleted project's export bucket.
  assertEquals((await insertProject(env.DB, "Second"))?.id, "3");
  sqlite.close();
});

Deno.test("a project stays when its log export token cannot be revoked", async () => {
  const { sqlite, logs, env } = setUp();
  seed(sqlite, 1);
  assertEquals(await withTokenApi(500, () => deleteProject(env, "1", "u")), "export-not-revoked");
  assertEquals(sqlite.prepare("SELECT COUNT(*) AS n FROM projects").get()?.n, 1);
  assertEquals(logs.has("1/a"), true);
  // Already removed in Cloudflare: nothing left to revoke.
  assertEquals(await withTokenApi(404, () => deleteProject(env, "1", "u")), "deleted");
  sqlite.close();
});

Deno.test("a project name can be used once, whatever its letter case (issue #150)", async () => {
  const { sqlite, env } = setUp();
  assertEquals((await insertProject(env.DB, "Shop"))?.name, "Shop");
  assertEquals(await insertProject(env.DB, "shop"), null);
  assertEquals((await insertProject(env.DB, "Shop 2"))?.name, "Shop 2");
  sqlite.close();
});
