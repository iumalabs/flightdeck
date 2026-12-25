import { assertEquals } from "@std/assert";
import { DatabaseSync } from "node:sqlite";
import { changeRole } from "../../worker/modules/identity/members.ts";
import { findRole, upsertUser } from "../../worker/modules/identity/users.ts";

const MIGRATIONS = new URL("../../worker/db/migrations/", import.meta.url);

function migrate(sqlite: DatabaseSync, only: (file: string) => boolean) {
  const files = [...Deno.readDirSync(MIGRATIONS)].map((entry) => entry.name).sort();
  for (const file of files.filter(only)) {
    sqlite.exec(Deno.readTextFileSync(new URL(file, MIGRATIONS)));
  }
}

function asD1(sqlite: DatabaseSync): D1Database {
  return {
    prepare: (sql: string) => ({
      bind: (...args: string[]) => ({
        first: () => Promise.resolve(sqlite.prepare(sql).get(...args) ?? null),
        run: () =>
          Promise.resolve({ meta: { changes: Number(sqlite.prepare(sql).run(...args).changes) } }),
      }),
    }),
    batch: async (statements: { run: () => Promise<unknown> }[]) => {
      const results = [];
      for (const statement of statements) results.push(await statement.run());
      return results;
    },
  } as unknown as D1Database;
}

function signIn(db: D1Database, sub: string) {
  return upsertUser(db, { sub, email: `${sub}@example.com`, idp: "test" });
}

Deno.test("the first user becomes admin, later ones members, and signing in again changes neither", async () => {
  const sqlite = new DatabaseSync(":memory:");
  migrate(sqlite, () => true);
  const db = asD1(sqlite);
  assertEquals((await signIn(db, "first")).role, "admin");
  assertEquals((await signIn(db, "second")).role, "member");
  assertEquals((await signIn(db, "first")).role, "admin");
  assertEquals((await signIn(db, "second")).role, "member");
  assertEquals(await findRole(db, "nobody"), null);
  sqlite.close();
});

Deno.test("the upgrade keeps existing users' access by making them admins", () => {
  const sqlite = new DatabaseSync(":memory:");
  migrate(sqlite, (file) => file < "0012");
  sqlite.exec("INSERT INTO users (sub, email, idp) VALUES ('old', 'old@example.com', 'test')");
  migrate(sqlite, (file) => file >= "0012");
  assertEquals(sqlite.prepare("SELECT role FROM users").get()?.role, "admin");
  sqlite.close();
});

Deno.test("roles change with an audit record, and the last admin stays", async () => {
  const sqlite = new DatabaseSync(":memory:");
  migrate(sqlite, () => true);
  const db = asD1(sqlite);
  await signIn(db, "a");
  await signIn(db, "b");

  assertEquals(await changeRole(db, "a", "member", "a"), "last-admin");
  assertEquals(await changeRole(db, "b", "member", "a"), "unchanged");
  assertEquals(await changeRole(db, "nobody", "admin", "a"), "not-found");
  assertEquals(sqlite.prepare("SELECT COUNT(*) AS n FROM audit_log").get()?.n, 0);

  assertEquals(await changeRole(db, "b", "admin", "a"), "changed");
  assertEquals(await changeRole(db, "a", "member", "b"), "changed");
  assertEquals(await findRole(db, "a"), "member");
  assertEquals(
    sqlite.prepare(
      "SELECT actor_sub, action, before_json, after_json FROM audit_log ORDER BY rowid",
    )
      .all().map((row) => ({ ...row })),
    [{
      actor_sub: "a",
      action: "member.role",
      before_json: '{"sub":"b","email":"b@example.com","role":"member"}',
      after_json: '{"sub":"b","email":"b@example.com","role":"admin"}',
    }, {
      actor_sub: "b",
      action: "member.role",
      before_json: '{"sub":"a","email":"a@example.com","role":"admin"}',
      after_json: '{"sub":"a","email":"a@example.com","role":"member"}',
    }],
  );
  sqlite.close();
});
