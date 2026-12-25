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
          assert(action, `no action found after an audit_log insert in ${entry.name}`);
          actions.add(action[1]);
        }
      }
    }
  };
  visit(new URL("../../worker/modules/", import.meta.url));
  assert(actions.size > 15);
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
