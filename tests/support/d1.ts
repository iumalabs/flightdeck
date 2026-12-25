// Playwright cannot load cloudflare.config.ts; a unit test checks that this is its database.
export const DATABASE_ID = "832ca74f-b6d9-4309-a815-311a61a70cb4";

/** Runs SQL on the local database of the Worker under test. */
export async function executeSql(sql: string): Promise<unknown[][]> {
  const command = new Deno.Command(Deno.execPath(), {
    args: ["task", "--quiet", "--eval", `cf d1 raw ${DATABASE_ID} --local --sql "$SQL"`],
    env: { SQL: sql, NO_COLOR: "1" },
    stdout: "piped",
    stderr: "piped",
  });
  const { success, stdout, stderr } = await command.output();
  if (!success) throw new Error(`cf d1 raw failed: ${new TextDecoder().decode(stderr)}`);
  const [{ results }] = JSON.parse(new TextDecoder().decode(stdout));
  return results.rows;
}
