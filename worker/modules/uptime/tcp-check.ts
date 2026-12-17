import type { CheckOutcome } from "./http-check.ts";

// TCP check execution via the Workers runtime's built-in socket API (research.md §2) — a
// dynamic import, not a static one: "cloudflare:sockets" only resolves inside the actual Workers
// runtime (real `wrangler dev`/deployed), not under plain `deno test`, so a static import here
// would break `deno test`'s module resolution for anything that imports this file, even indirectly
// and even when this function is never called. Verified live via contract tests, not a unit test.
const CLOUDFLARE_UNREACHABLE =
  "TCP checks can't reach Cloudflare-proxied hosts or Cloudflare's own IPs. This says nothing " +
  "about whether the target is up; use an HTTP check instead.";

// The Workers socket API refuses Cloudflare-owned destinations outright (issue #149). Its raw
// message reads like an outage, so it is replaced with what actually happened.
export function describeTcpError(err: unknown): string {
  if (!(err instanceof Error)) return "connection failed";
  return /cannot connect to the specified address/i.test(err.message)
    ? CLOUDFLARE_UNREACHABLE
    : err.message;
}

export async function runTcpCheck(target: string): Promise<CheckOutcome> {
  const [hostname, portStr] = target.split(":");
  const port = Number(portStr);
  const start = Date.now();
  try {
    const { connect } = await import("cloudflare:sockets");
    const socket = connect({ hostname, port });
    await socket.opened;
    const latencyMs = Date.now() - start;
    try {
      socket.close();
    } catch {
      // best-effort — the connection already succeeded, which is what this check measures
    }
    return { succeeded: true, latencyMs, detail: null };
  } catch (err) {
    return {
      succeeded: false,
      latencyMs: null,
      detail: describeTcpError(err),
    };
  }
}
