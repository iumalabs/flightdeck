// issue #261: the address a project without checks probably wants monitored, read from the request
// URLs of its own errors. Only ever a suggestion. A DSN key is public, so anyone holding it can send
// an event with any URL, and FlightDeck must not start calling an address chosen that way until a
// person confirms it.

const ISSUES_READ = 50;
const PRODUCTION = new Set(["production", "prod"]);
const PRIVATE_SUFFIXES =
  /\.(localhost|local|internal|intranet|lan|home|corp|test|example|invalid|home\.arpa)$/;

// The origin of a URL on the public internet, or null. Path, query and credentials are dropped.
export function publicOrigin(value: unknown): string | null {
  if (typeof value !== "string") return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  const host = url.hostname.replace(/\.$/, "");
  // A name whose last label starts with a letter: leaves out IPv4, IPv6 and single-label hosts.
  if (!/\.[a-z][a-z0-9-]*$/.test(host) || PRIVATE_SUFFIXES.test(host)) return null;
  if (url.port) return null;
  return `${url.protocol}//${host}`;
}

export interface RequestSource {
  url: unknown;
  environment: string | null;
}

// One vote per source; on a tie the first one, which is the most recent.
export function mostCommonOrigin(sources: RequestSource[]): string | null {
  const votes = new Map<string, number>();
  for (const { url, environment } of sources) {
    if (environment && !PRODUCTION.has(environment.toLowerCase())) continue;
    const origin = publicOrigin(url);
    if (origin) votes.set(origin, (votes.get(origin) ?? 0) + 1);
  }
  let best: string | null = null;
  for (const [origin, count] of votes) {
    if (best === null || count > votes.get(best)!) best = origin;
  }
  return best;
}

// The latest event of each recent issue: a bounded, indexed read, and one noisy issue has one vote.
export async function suggestTarget(db: D1Database, projectId: string): Promise<string | null> {
  const { results } = await db
    .prepare(
      `SELECT json_extract(e.payload, '$.request.url') AS url, e.environment
       FROM (SELECT id, last_seen FROM issues WHERE project_id = ?1
             ORDER BY last_seen DESC LIMIT ?2) i
       JOIN events e ON e.id = (SELECT id FROM events WHERE issue_id = i.id
                                ORDER BY received_at DESC LIMIT 1)
       ORDER BY i.last_seen DESC`,
    )
    .bind(projectId, ISSUES_READ)
    .all<RequestSource>();
  return mostCommonOrigin(results ?? []);
}
