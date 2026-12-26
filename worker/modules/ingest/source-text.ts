// What the original source says about a stack frame, besides its position (issue #244).

const MAX_LINE_LENGTH = 200;
const LINES_AROUND = 5;

/** The line of a frame. Of a very long one, such as in a generated file, the part from `column` on. */
export function lineOfFrame(lines: string[], lineno: number, column: number): string | undefined {
  const line = lines[lineno - 1];
  if (line === undefined || line.length <= MAX_LINE_LENGTH) return line;
  return line.slice(column, column + MAX_LINE_LENGTH);
}

/** The lines before and after the one of a frame. */
export function linesAroundFrame(
  lines: string[],
  lineno: number,
): { pre_context: string[]; post_context: string[] } {
  const cut = (from: number, to: number) =>
    lines.slice(Math.max(from, 0), Math.max(to, 0)).map((line) => line.slice(0, MAX_LINE_LENGTH));
  return {
    pre_context: cut(lineno - 1 - LINES_AROUND, lineno - 1),
    post_context: cut(lineno, lineno + LINES_AROUND),
  };
}

/** The name of the function that is called at a position: "total" for `new Basket().items.total(1)`. */
export function calledName(lines: string[], lineno: number, column: number): string | undefined {
  const code = lines[lineno - 1]?.slice(column);
  return code?.match(/^(?:new\s+)?(?:[\w$]+[?!]?\.)*([\w$]+)/)?.[1];
}

const KEYWORDS = new Set(["if", "for", "while", "switch", "catch", "return", "function", "new"]);

/** Whether one of the lines defines a function, method or class of that name, by how it looks. */
function defines(lines: string[], name: string): boolean {
  if (KEYWORDS.has(name)) return false;
  const word = `(?<![\\w$])${name.replaceAll("$", "\\$")}(?![\\w$])`;
  const definition = new RegExp([
    `(?:function\\s*\\*?|class)\\s+${word}`,
    // const name = () => …, name: async function …, const name: Type = useCallback(…
    `${word}(?:\\s*:[^=]*)?\\s*[=:]\\s*(?:async\\b|function\\b|\\(|[\\w$]+\\s*=>|[\\w$.]+\\()`,
    // A method: name(a, b) {
    `^\\s*(?:(?:public|private|protected|static|override|async|get|set)\\s+|\\*\\s*|#)*${word}` +
    `\\s*(?:<[^>]*>)?\\((?:.*\\{|.*[(,]\\s*$|\\s*$)`,
  ].join("|"));
  return lines.some((line) => line.includes(name) && definition.test(line));
}

/**
 * The original name of the function that a frame is in, or undefined when it is not known. `called` is
 * the name at the call in the frame outside it, `sent` the one from the browser. The first is wrong
 * when the browser leaves out a frame in between, such as `map` in `items.map(render)`, and the second
 * is often minified. So a name counts only when the file has a function of that name by that line.
 */
export function functionName(
  lines: string[],
  lineno: number,
  called: string | undefined,
  sent: string | undefined,
): string | undefined {
  const code = lines.slice(0, lineno);
  if (called && defines(code, called)) return called;
  // Names this short are almost always from the minifier, and looking for them takes the longest.
  const isOriginal = (name: string) => name.length > 2 && defines(code, name);
  const words = sent?.match(/[\w$]+/g) ?? [];
  if (words.length > 0 && words.every(isOriginal)) return sent;
  const last = words.at(-1);
  return last && isOriginal(last) ? last : undefined;
}
