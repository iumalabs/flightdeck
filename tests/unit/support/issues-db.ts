import { DatabaseSync } from "node:sqlite";

const MIGRATIONS = new URL("../../../worker/db/migrations/", import.meta.url);

// A migrated in-memory database with two projects (50 and 51) and the user `me`.
export function open(): { sqlite: DatabaseSync; db: D1Database } {
  const sqlite = new DatabaseSync(":memory:");
  for (const file of [...Deno.readDirSync(MIGRATIONS)].map((entry) => entry.name).sort()) {
    sqlite.exec(Deno.readTextFileSync(new URL(file, MIGRATIONS)));
  }
  sqlite.exec(`
    INSERT INTO projects (id, name, dsn_public_key) VALUES (50, 'Shop', 'k50'), (51, 'Blog', 'k51');
    INSERT INTO users (sub, email, idp) VALUES ('me', 'me@example.com', 'test');
  `);
  const statement = (sql: string, args: (string | null)[] = []) => ({
    bind: (...next: (string | null)[]) => statement(sql, next),
    first: () => Promise.resolve(sqlite.prepare(sql).get(...args) ?? null),
    all: () => Promise.resolve({ results: sqlite.prepare(sql).all(...args) }),
    run: () =>
      Promise.resolve({ meta: { changes: Number(sqlite.prepare(sql).run(...args).changes) } }),
  });
  const db = {
    prepare: (sql: string) => statement(sql),
    batch: async (statements: ReturnType<typeof statement>[]) => {
      const results = [];
      for (const item of statements) {
        // `all` reports no changes and `run` no rows, so ask for whichever the statement has.
        const before = sqlite.prepare("SELECT total_changes() AS n").get()!.n as number;
        const { results: rows } = await item.all();
        const after = sqlite.prepare("SELECT total_changes() AS n").get()!.n as number;
        results.push({ results: rows, meta: { changes: after - before } });
      }
      return results;
    },
  } as unknown as D1Database;
  return { sqlite, db };
}

interface Seed {
  id: string;
  project?: number;
  title?: string;
  culprit?: string;
  status?: string;
  mode?: string;
  count?: number;
  first?: string;
  last?: string;
  events?: { id?: string; at: string; environment?: string; release?: string; payload?: string }[];
}

export function seed(sqlite: DatabaseSync, issue: Seed) {
  const project = issue.project ?? 50;
  sqlite.prepare(
    `INSERT INTO issues (id, project_id, fingerprint, title, culprit, status, resolved_mode, event_count, first_seen, last_seen)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    issue.id,
    project,
    issue.id,
    issue.title ?? issue.id,
    issue.culprit ?? null,
    issue.status ?? "unresolved",
    issue.mode ?? null,
    issue.count ?? 1,
    issue.first ?? "2026-06-01 00:00:00",
    issue.last ?? "2026-06-01 00:00:00",
  );
  for (const event of issue.events ?? []) {
    const id = crypto.randomUUID();
    sqlite.prepare(
      `INSERT INTO events (id, issue_id, project_id, sdk_event_id, release, environment, payload, received_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      event.id ?? id,
      issue.id,
      project,
      id,
      event.release ?? null,
      event.environment ?? null,
      event.payload ?? "{}",
      event.at,
    );
  }
}
