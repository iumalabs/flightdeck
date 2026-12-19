import { assertEquals } from "@std/assert";
import { SETTINGS } from "../../app/pages/SelfHostingPage.tsx";

async function readSources(dir: URL): Promise<string> {
  let text = "";
  for await (const entry of Deno.readDir(dir)) {
    const url = new URL(entry.name + (entry.isDirectory ? "/" : ""), dir);
    if (entry.isDirectory) text += await readSources(url);
    else if (entry.name.endsWith(".ts")) text += await Deno.readTextFile(url);
  }
  return text;
}

Deno.test("the self-hosting page lists only settings the Worker reads (issue #153)", async () => {
  const worker = await readSources(new URL("../../worker/", import.meta.url));
  const unknown = SETTINGS.filter(({ key }) => !new RegExp(`env\\.${key}\\b`).test(worker));
  assertEquals(unknown, []);
});
