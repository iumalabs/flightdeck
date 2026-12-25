import { assertEquals, assertLess } from "@std/assert";
import {
  isSecretName,
  scrub,
  scrubLogRecord,
  scrubText,
} from "../../worker/modules/ingest/scrub.ts";

// Assembled at run time, so that secret scanners do not report this file.
const JWT = ["eyJhbGciOiJIUzI1NiJ9", "eyJzdWIiOiIxMjM0In0", "c2lnbmF0dXJl"].join(".");
const GITHUB_TOKEN = `ghp_${"a1B2".repeat(9)}`;

Deno.test("names that hold secrets are recognized in every spelling", () => {
  for (
    const name of [
      "password",
      "DB_PASSWORD",
      "userPassword",
      "client_secret",
      "Authorization",
      "http.request.header.authorization",
      "X-Api-Key",
      "apiKey",
      "accessToken",
      "csrf_token",
      "Cookie",
      "Set-Cookie",
      "session_id",
      "cvv",
    ]
  ) assertEquals(isSecretName(name), true, name);
});

Deno.test("names that only look similar are kept", () => {
  for (
    const name of [
      "gen_ai.usage.input_tokens",
      "author",
      "session.id",
      "trace_id",
      "event_id",
      "cookie_consent",
      "filename",
      "classname",
      "key",
    ]
  ) assertEquals(isSecretName(name), false, name);
});

Deno.test("secrets are cut out of text and the rest stays readable", () => {
  const cases: [string, string][] = [
    ["Authorization: Bearer abcdef0123456789abcdef", "Authorization: Bearer [Filtered]"],
    [`invalid jwt ${JWT} for user 7`, "invalid jwt [Filtered] for user 7"],
    [`push failed with ${GITHUB_TOKEN}`, "push failed with [Filtered]"],
    [
      "connect postgres://app:hunter2@db:5432/shop failed",
      "connect postgres://app:[Filtered]@db:5432/shop failed",
    ],
    ["GET /reset?token=abc123&lang=en", "GET /reset?token=[Filtered]&lang=en"],
    ["login user=max password=hunter2 ok=1", "login user=max password=[Filtered] ok=1"],
    [
      '{"user":"max","password":"a\\"b","ok":true}',
      '{"user":"max","password":"[Filtered]","ok":true}',
    ],
    ["card 4242 4242 4242 4242 declined", "card [Filtered] declined"],
    ["card 378282246310005 declined", "card [Filtered] declined"],
    [
      "-----BEGIN RSA PRIVATE KEY-----\nMIIE\n-----END RSA PRIVATE KEY----- loaded",
      "[Filtered] loaded",
    ],
  ];
  for (const [input, expected] of cases) assertEquals(scrubText(input), expected);
});

Deno.test("ordinary text is not touched", () => {
  for (
    const text of [
      "Cannot read properties of undefined (reading 'total')",
      "order 4242424242424241 not found", // fails the card check digit
      "at 1766668800123 took 42ms",
      "trace 4bf92f3577b34da6a3ce929d0e0e4736",
      "the token has expired",
      "Basic plan is required",
      "https://example.com/a@b/c?page=2",
    ]
  ) assertEquals(scrubText(text), text);
});

Deno.test("an event keeps its structure, its source code and its user", () => {
  const event = {
    event_id: "9ec79c33ec9942ab8353589fcb2e04dc",
    user: { id: "7", email: "max@example.com" },
    request: {
      headers: [["Authorization", "Basic dXNlcjpwYXNz"], ["Accept", "text/html"]],
      cookies: { theme: "dark" },
      data: '{"password":"x"}',
    },
    extra: { password: null, api_key: "", has_token: true, attempts: 3 },
    exception: {
      values: [{
        stacktrace: {
          frames: [{
            context_line: "const token=next();",
            pre_context: ["password=read()"],
            vars: { password: "hunter2", id: "7" },
          }],
        },
      }],
    },
  };
  const original = structuredClone(event);
  const scrubbed = scrub(event);
  assertEquals(event, original);
  assertEquals(scrubbed, {
    ...original,
    request: {
      headers: [["Authorization", "[Filtered]"], ["Accept", "text/html"]],
      cookies: "[Filtered]" as unknown as { theme: string },
      data: '{"password":"[Filtered]"}',
    },
    exception: {
      values: [{
        stacktrace: {
          frames: [{
            context_line: "const token=next();",
            pre_context: ["password=read()"],
            vars: { password: "[Filtered]", id: "7" },
          }],
        },
      }],
    },
  });
});

Deno.test("log attributes keep their { value, type } wrapper", () => {
  assertEquals(
    scrubLogRecord({
      timestamp: 1,
      level: "info",
      body: "token=abc",
      attributes: {
        "api_key": { value: "k", type: "string" },
        "url": { value: "https://a.b/?secret=1", type: "string" },
        "input_tokens": { value: 12, type: "integer" },
      },
    }),
    {
      timestamp: 1,
      level: "info",
      body: "token=[Filtered]",
      attributes: {
        "api_key": { value: "[Filtered]", type: "string" },
        "url": { value: "https://a.b/?secret=[Filtered]", type: "string" },
        "input_tokens": { value: 12, type: "integer" },
      },
    },
  );
});

// The largest accepted envelope is 1 MB. Quadratic matching would take minutes on these.
Deno.test("repetitive input is processed quickly", () => {
  for (
    const piece of [
      "eyJ",
      "-eyJ",
      "eyJaaaaaaaa.",
      "a",
      "-a",
      "token",
      '"token":"',
      "://a:",
      "Bearer ",
      "-----BEGIN PRIVATE KEY-----",
      "4242 ",
      "sk-",
      "\\",
    ]
  ) {
    const input = piece.repeat(Math.ceil(1_000_000 / piece.length));
    const start = performance.now();
    scrubText(input);
    assertLess(performance.now() - start, 1_500, piece);
  }
});
