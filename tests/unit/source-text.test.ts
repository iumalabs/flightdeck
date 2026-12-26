import { assertEquals } from "@std/assert";
import {
  calledName,
  functionName,
  lineOfFrame,
  linesAroundFrame,
} from "../../worker/modules/ingest/source-text.ts";

Deno.test("calledName reads the function that is called at a position", () => {
  const cases: [string, string | undefined][] = [
    ["run();", "run"],
    ["new Basket().total(1)", "Basket"],
    ["cart.items.total(1)", "total"],
    ["cart!.pay?.()", "pay"],
    ["$store.$get()", "$get"],
    ["({})", undefined],
    ["", undefined],
  ];
  for (const [code, name] of cases) assertEquals(calledName([`  ${code}`], 1, 2), name, code);
  assertEquals(calledName([], 5, 0), undefined);
});

Deno.test("functionName accepts a name only when the file has such a function", () => {
  for (
    const definition of [
      "export async function save(a: string) {",
      "function* save() {",
      "class save extends Base {",
      "const save = () => 1;",
      "const save = async (a) => {",
      "const save: Handler<X> = useCallback((a) => {",
      "  save: function () {",
      "  save = (a) => {",
      "  private async save<T>(a: T): Promise<void> {",
      "  #save(a) {",
      "  save(",
    ]
  ) {
    assertEquals(functionName([definition], 1, "save", "t"), "save", definition);
  }
  for (
    const code of ["save(1);", "const saved = () => 1;", "x.save({ a: 1 });", "const save = 1;", ""]
  ) {
    assertEquals(functionName([code], 1, "save", "t"), undefined, code);
  }
  assertEquals(functionName(["if (a) {"], 1, "if", undefined), undefined);
  assertEquals(functionName(["", "function save() {"], 1, "save", undefined), undefined);
});

Deno.test("functionName falls back to the name from the browser when it is an original one", () => {
  const lines = ["function render(item) {", "class Basket {", "  total() {"];
  // The browser leaves out the frame of `map` in items.map(render).
  assertEquals(functionName(lines, 3, "map", "render"), "render");
  assertEquals(functionName(lines, 3, undefined, "Basket.total"), "Basket.total");
  assertEquals(functionName(lines, 3, undefined, "ug.total"), "total");
  assertEquals(functionName(lines, 3, undefined, "dg"), undefined);
  assertEquals(functionName(lines, 3, undefined, "?"), undefined);
});

Deno.test("lineOfFrame cuts a very long line", () => {
  assertEquals(lineOfFrame(["a", "  b"], 2, 2), "  b");
  assertEquals(lineOfFrame(["x".repeat(500) + "y".repeat(500)], 1, 500), "y".repeat(200));
  assertEquals(lineOfFrame([], 1, 0), undefined);
});

Deno.test("linesAroundFrame returns up to five lines on each side", () => {
  const lines = Array.from({ length: 20 }, (_, i) => `line ${i + 1}`);
  const around = (lineno: number) => {
    const { pre_context, post_context } = linesAroundFrame(lines, lineno);
    return [pre_context.length, pre_context[0], post_context.length, post_context.at(-1)];
  };
  assertEquals(around(10), [5, "line 5", 5, "line 15"]);
  assertEquals(around(1), [0, undefined, 5, "line 6"]);
  assertEquals(around(3), [2, "line 1", 5, "line 8"]);
  assertEquals(around(20), [5, "line 15", 0, undefined]);
  assertEquals(linesAroundFrame(["x".repeat(500), "b"], 2).pre_context[0].length, 200);
});
