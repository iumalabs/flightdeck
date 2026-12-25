import type { RawLogRecord } from "./log-consumer.ts";

// Removes well-known secrets from telemetry before it is stored, queued or broadcast (issue #193).
// Two rules: a value whose name says it is a secret is replaced whole, and secrets with a
// recognizable shape are cut out of any text. Emails, user ids and IP addresses are kept: an app
// sends those on purpose to find the affected user.

export const FILTERED = "[Filtered]";

// Compared with the name in lower case and without "_", "-" and spaces.
const SECRET_NAME = new RegExp(
  [
    "password",
    "passwd",
    "passphrase",
    "secret",
    "credential",
    "authorization",
    "apikey",
    "accesskey",
    "privatekey",
    "sessionid",
    "cardnumber",
    "creditcard",
    "token$", // not "tokens", which is usually a count
    "(^|\\.)(pwd|auth|cookies?|setcookie|jwt|cvv|cvc|ssn)$",
  ].join("|"),
);

export function isSecretName(name: string): boolean {
  return name.length <= 200 && SECRET_NAME.test(name.toLowerCase().replace(/[_\-\s]/g, ""));
}

// Every pattern can only start where a new word starts or has a bounded length, so a hostile
// payload cannot make matching slow.
const NAMED =
  "(?:password|passwd|passphrase|pwd|secret|credential|api[_-]?key|access[_-]?key|token)";
const PRIVATE_KEY =
  /-----BEGIN [A-Z ]{0,40}PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]{0,40}PRIVATE KEY-----|$)/g;
const AUTH_SCHEME = /\b(Bearer|Basic)(\s{1,8})[\w.~+/=-]{16,}/gi;
const JWT = /(?<![\w.-])eyJ[\w-]{8,}\.[\w-]{8,}(?:\.[\w-]*)?/g;
const VENDOR_KEY =
  /(?<![\w-])(?:(?:AKIA|ASIA)[A-Z0-9]{16}|gh[pousr]_\w{30,}|github_pat_\w{30,}|xox[abeoprs]-[\w-]{10,}|(?:sk|rk)_live_\w{16,}|sk-[\w-]{20,}|AIza[\w-]{35})/g;
const URL_PASSWORD = /(:\/\/[^\s/:@?#]{0,200}:)[^\s/@]{1,200}(?=@)/g;
const ASSIGNMENT = new RegExp(`(?<![\\w-])([\\w-]{0,40}${NAMED}=)[^\\s&,;"'<>]+`, "gi");
const JSON_PAIR = new RegExp(
  `("[\\w-]{0,40}${NAMED}"\\s{0,8}:\\s{0,8}")[^"\\\\]*(?:\\\\.[^"\\\\]*)*(?=")`,
  "gi",
);
const CARD =
  /(?<![\w.-])(?:4\d{3}|5[1-5]\d{2}|2[2-7]\d{2}|6011|65\d{2})(?:[ -]?\d{4}){3}(?![\w-])/g;
const AMEX = /(?<![\w.-])3[47]\d{2}[ -]?\d{6}[ -]?\d{5}(?![\w-])/g;

// The check digit every card number has: tells a card from an order number of the same length.
function passesLuhn(text: string): boolean {
  const digits = text.replace(/\D/g, "");
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let digit = Number(digits[digits.length - 1 - i]);
    if (i % 2 === 1) digit = digit * 2 > 9 ? digit * 2 - 9 : digit * 2;
    sum += digit;
  }
  return sum % 10 === 0;
}

export function scrubText(text: string): string {
  if (text.length < 8) return text;
  const maskCard = (match: string) => passesLuhn(match) ? FILTERED : match;
  return text
    .replace(PRIVATE_KEY, FILTERED)
    .replace(AUTH_SCHEME, `$1$2${FILTERED}`)
    .replace(JWT, FILTERED)
    .replace(VENDOR_KEY, FILTERED)
    .replace(URL_PASSWORD, `$1${FILTERED}`)
    .replace(ASSIGNMENT, `$1${FILTERED}`)
    .replace(JSON_PAIR, `$1${FILTERED}`)
    .replace(CARD, maskCard)
    .replace(AMEX, maskCard);
}

// Lines of the app's own source code: `token=next()` in minified code is not a secret, and masking
// it would make the stack trace unreadable.
const SOURCE_LINES = new Set(["context_line", "pre_context", "post_context"]);

/** Returns a copy with secrets replaced; the input is not changed. */
export function scrub<T>(value: T): T {
  return scrubValue(value) as T;
}

function scrubValue(value: unknown): unknown {
  if (typeof value === "string") return scrubText(value);
  if (Array.isArray(value)) {
    // Headers, cookies and tags may come as [name, value] pairs.
    if (value.length === 2 && typeof value[0] === "string" && isSecretName(value[0])) {
      return [value[0], mask(value[1])];
    }
    return value.map(scrubValue);
  }
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value).map(([name, item]) => {
      if (SOURCE_LINES.has(name)) return [name, item];
      return [name, isSecretName(name) ? mask(item) : scrubValue(item)];
    }),
  );
}

// Whether a secret was set at all is often the clue, so empty values and flags stay as they are.
function mask(value: unknown): unknown {
  const keep = value === null || value === undefined || value === "" || typeof value === "boolean";
  return keep ? value : FILTERED;
}

// Log attributes are wrapped as { value, type }, and the wrapper has to survive.
export function scrubLogRecord(record: RawLogRecord): RawLogRecord {
  return {
    ...record,
    body: scrubText(record.body),
    attributes: record.attributes && Object.fromEntries(
      Object.entries(record.attributes).map(([name, typed]) => [
        name,
        typed && typeof typed === "object"
          ? { ...typed, value: isSecretName(name) ? mask(typed.value) : scrubValue(typed.value) }
          : typed,
      ]),
    ),
  };
}
