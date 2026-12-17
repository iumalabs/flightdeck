import { cors } from "hono/cors";

// Browser SDKs post to this origin from customer pages, so the public ingest surface must be
// readable cross-origin. Without it the SDK treats every accepted event as a network failure and
// can never see the rate-limit header it is supposed to back off on. Safe as a wildcard: these
// routes authenticate by DSN key only and never read the session cookie (constitution Principle I).
// MUST NOT be mounted on /api/internal.
export const ingestCors = cors({
  origin: "*",
  allowMethods: ["GET", "POST", "OPTIONS"],
  allowHeaders: ["Content-Type", "Content-Encoding", "X-Sentry-Auth", "sentry-trace", "baggage"],
  exposeHeaders: ["X-Sentry-Rate-Limits", "Retry-After"],
  maxAge: 3600,
});
