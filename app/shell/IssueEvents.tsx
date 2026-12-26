import { useState } from "react";
import { useApi, withProject } from "../lib/use-api.ts";
import type { ApiFailure } from "../lib/use-api.ts";
import { formatAbsolute } from "../lib/format.ts";
import { Link } from "../lib/navigation.tsx";
import { Badge, Button, LoadError, Loading, Section, TimeAgo } from "../ui/ui.tsx";
import { ReleaseName } from "./ReleaseName.tsx";
import { eventPath, pathFor } from "./paths.ts";
import type { StackFrame } from "./StackTrace.tsx";

export interface Breadcrumb {
  timestamp?: string | number;
  category?: string | null;
  message?: string | null;
  data?: Record<string, unknown>;
}

export interface EventDetails {
  stacktrace: { frames?: StackFrame[] } | null;
  breadcrumbs: Breadcrumb[];
  tags: Record<string, string>;
  contexts: Record<string, unknown>;
  user: { id?: string; email?: string; username?: string; ip_address?: string } | null;
}

export interface IssueEvent {
  id: string;
  receivedAt: string;
  environment: string | null;
  release: string | null;
  traceId: string | null;
  newerId: string | null;
  olderId: string | null;
  details: EventDetails | null;
}

function Step({ href, children }: { href: string | null; children: string }) {
  return href
    ? <Link href={href} className="fd-step">{children}</Link>
    : <span className="fd-step" aria-disabled="true">{children}</span>;
}

// Says which event the page shows, and steps through the others.
export function EventBar({ issueId, event }: { issueId: string; event: IssueEvent }) {
  return (
    <nav aria-label="Events" className="fd-card fd-event-bar">
      <span style={{ display: "inline-flex", alignItems: "center", gap: 10 }}>
        <span>
          Event from {formatAbsolute(event.receivedAt)}{" "}
          <span className="fd-muted">
            (<TimeAgo value={event.receivedAt} />)
          </span>
        </span>
        {!event.newerId && <Badge>Latest</Badge>}
      </span>
      <span>
        {event.newerId && (
          <Link href={pathFor("issues", issueId)} className="fd-step">Go to latest</Link>
        )}
        <Step href={event.olderId && eventPath(issueId, event.olderId)}>← Older</Step>
        <Step href={event.newerId && eventPath(issueId, event.newerId)}>Newer →</Step>
      </span>
    </nav>
  );
}

interface EventPage {
  events: {
    id: string;
    receivedAt: string;
    environment: string | null;
    release: string | null;
    message: string | null;
    user: string | null;
  }[];
  next: string | null;
}

export function EventHistory(
  { issueId, projectId, currentId }: {
    issueId: string;
    projectId: string | null;
    currentId: string | null;
  },
) {
  const path = `/issues/${encodeURIComponent(issueId)}/events`;
  const first = useApi<EventPage>(withProject(path, projectId));
  const [older, setOlder] = useState<EventPage[]>([]);
  const [busy, setBusy] = useState(false);
  const [olderError, setOlderError] = useState<ApiFailure | null>(null);

  const pages = first.data ? [first.data, ...older] : [];
  const next = pages.at(-1)?.next ?? null;

  const loadOlder = async () => {
    if (!next) return;
    setBusy(true);
    setOlderError(null);
    try {
      const res = await fetch(
        `/api/internal/v1${withProject(`${path}?before=${encodeURIComponent(next)}`, projectId)}`,
        { credentials: "same-origin" },
      );
      if (res.ok) {
        const page = await res.json() as EventPage;
        setOlder((prev) => [...prev, page]);
      } else setOlderError({ status: res.status });
    } catch {
      setOlderError({ status: null });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Section title="All events">
      {first.loading && <Loading rows={3} />}
      {first.error && <LoadError what="events" error={first.error} onRetry={first.reload} />}
      {first.data && (
        <div className="fd-card fd-table-card">
          <table className="fd-table fd-events">
            <thead>
              <tr>
                <th scope="col">Event</th>
                <th scope="col">User</th>
                <th scope="col">Environment</th>
                <th scope="col">Release</th>
              </tr>
            </thead>
            <tbody>
              {pages.flatMap((page) => page.events).map((event) => (
                <tr key={event.id} aria-current={event.id === currentId ? "true" : undefined}>
                  <td>
                    <Link href={eventPath(issueId, event.id)} className="fd-row-link">
                      {formatAbsolute(event.receivedAt)}
                    </Link>
                    {event.message && <div className="fd-muted fd-truncate">{event.message}</div>}
                  </td>
                  <td data-label="User" className="fd-truncate" title={event.user ?? undefined}>
                    {event.user ?? "–"}
                  </td>
                  <td data-label="Environment">{event.environment ?? "–"}</td>
                  <td data-label="Release" style={{ overflowWrap: "anywhere" }}>
                    {event.release ? <ReleaseName version={event.release} /> : "–"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {olderError && <LoadError what="older events" error={olderError} onRetry={loadOlder} />}
      {next && !olderError && (
        <div style={{ marginTop: 16 }}>
          <Button disabled={busy} onClick={loadOlder}>Load older</Button>
        </div>
      )}
    </Section>
  );
}
