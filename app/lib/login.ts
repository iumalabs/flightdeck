// Sign-in that comes back to the app page it started from, so links in alerts survive an expired
// session. The server validates `next` (worker/auth/next-path.ts).
export function loginHref(): string {
  const { pathname, search } = globalThis.location;
  return pathname.startsWith("/web-app/")
    ? `/login?next=${encodeURIComponent(pathname + search)}`
    : "/login";
}
