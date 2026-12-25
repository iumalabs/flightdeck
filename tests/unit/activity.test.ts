import { assert, assertEquals, assertNotEquals } from "@std/assert";
import { describeAction, describeDetails } from "../../app/shell/activity.ts";
import { parseDetails } from "../../worker/modules/identity/audit-routes.ts";

Deno.test("every action the Worker records has a readable description", () => {
  const actions = new Set<string>();
  const visit = (dir: URL) => {
    for (const entry of Deno.readDirSync(dir)) {
      if (entry.isDirectory) visit(new URL(`${entry.name}/`, dir));
      else {
        const source = Deno.readTextFileSync(new URL(entry.name, dir));
        for (const insert of source.split("INTO audit_log").slice(1)) {
          const action = insert.match(/["'](\w+\.\w+)["']/);
          // Without an action after the insert, the file picks one from a table: take them all.
          const found = action ? [action] : [...source.matchAll(/["'](\w+\.\w+)["']/g)];
          assert(found.length > 0, `no action found for an audit_log insert in ${entry.name}`);
          for (const [, name] of found) actions.add(name);
        }
      }
    }
  };
  visit(new URL("../../worker/modules/", import.meta.url));
  assert(actions.size > 15);
  assert(actions.has("issue.ignore"));
  for (const action of actions) assertNotEquals(describeAction(action), action);
  assertEquals(describeAction("future.action"), "future.action");
});

Deno.test("webhook addresses are cut to their host", () => {
  assertEquals(
    parseDetails('{"checkId":"c","webhookUrl":"https://hooks.example.com/T0/secret?k=1"}'),
    { checkId: "c", webhookUrl: "https://hooks.example.com/…" },
  );
  assertEquals(parseDetails('{"webhookUrl":"nonsense"}'), { webhookUrl: "[hidden]" });
  assertEquals(parseDetails('{"webhookUrl":null}'), { webhookUrl: null });
  for (const broken of [null, "", "{", "[1]", "null", "3"]) assertEquals(parseDetails(broken), {});
});

Deno.test("details are listed with readable names, without empty values", () => {
  assertEquals(
    describeDetails({ projectId: "1", name: "Shop", tokenId: null, webhookUrl: "", seeded: true }),
    ["project: 1", "name: Shop", "seeded: true"],
  );
});
