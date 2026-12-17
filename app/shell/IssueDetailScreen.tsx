import { useState } from "react";
import type { ReactNode } from "react";
import { useApi, withProject } from "../lib/use-api.ts";
import { Link } from "../lib/navigation.tsx";
import { formatCount, formatTime } from "../lib/format.ts";
import {
  Badge,
  Button,
  Empty,
  LevelBadge,
  LoadError,
  Loading,
  Section,
  TimeAgo,
} from "../ui/ui.tsx";
import { Trend } from "../ui/Trend.tsx";
import type { TrendPoint } from "../ui/Trend.tsx";
import { formatValue, StackTrace } from "./StackTrace.tsx";
import type { StackFrame } from "./StackTrace.tsx";
import { pathFor } from "./paths.ts";

interface Breadcrumb {
  timestamp?: string | number;
  category?: string | null;
  message?: string | null;
  data?: Record<string, unknown>;
}

interface IssueDetail {
  id: string;
  title: string;
  culprit: string | null;
  level: string;
  eventCount: number;
  firstSeen: string;
  lastSeen: string;
  latestEvent: {
    stacktrace: { frames?: StackFrame[] } | null;
    breadcrumbs: Breadcrumb[];
    tags: Record<string, string>;
    contexts: Record<string, unknown>;
    user: { id?: string; email?: string; username?: string; ip_address?: string } | null;
  } | null;
  /** False when retention has removed every stored event of this issue. */
  eventDataRetained: boolean;
  suspectCommit: { sha: string; message: string; author: string; url: string } | null;
  traceId: string | null;
  environment: string | null;
  release: string | null;
  trend: TrendPoint[];
  status: string;
  regressed: boolean;
  feedback: {
    id: string;
    message: string;
    name: string | null;
    contactEmail: string | null;
    receivedAt: string;
  }[];
}

type Fact = [label: string, value: ReactNode];

function Facts({ facts }: { facts: Fact[] }) {
  return (
    <dl className="fd-facts">
      {facts.filter(([, value]) => value !== null && value !== undefined && value !== "").map((
        [label, value],
      ) => (
        <div key={label} style={{ display: "contents" }}>
          <dt>{label}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function Breadcrumbs({ crumbs }: { crumbs: Breadcrumb[] }) {
  return (
    <div className="fd-card">
      {crumbs.map((crumb, i) => (
        <div key={i} className="fd-row fd-crumb">
          <span className="fd-muted">
            {crumb.timestamp === undefined ? "" : formatTime(crumb.timestamp)}
          </span>
          <span className="fd-muted fd-truncate">{crumb.category ?? "log"}</span>
          <span>{crumb.message ?? (crumb.data ? formatValue(crumb.data) : "")}</span>
        </div>
      ))}
    </div>
  );
}

type Action = "resolve" | "resolve-next" | "unresolve";

const ACTION_REQUEST: Record<Action, { path: string; body?: unknown }> = {
  resolve: { path: "resolve", body: { mode: "exact" } },
  "resolve-next": { path: "resolve", body: { mode: "next-release" } },
  unresolve: { path: "unresolve" },
};

export interface IssueDetailScreenProps {
  issueId: string;
  projectId: string | null;
  onViewTrace: (traceId: string) => Promise<boolean>;
}

export function IssueDetailScreen({ issueId, projectId, onViewTrace }: IssueDetailScreenProps) {
  const request = useApi<IssueDetail>(
    withProject(`/issues/${encodeURIComponent(issueId)}`, projectId),
  );
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const run = async (action: Action) => {
    setBusy(true);
    setMessage(null);
    const { path, body } = ACTION_REQUEST[action];
    try {
      const res = await fetch(`/api/internal/v1/issues/${encodeURIComponent(issueId)}/${path}`, {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body ?? {}),
      });
      if (!res.ok) throw new Error(String(res.status));
      request.reload();
    } catch {
      setMessage("Couldn't update this issue. Try again.");
    } finally {
      setBusy(false);
    }
  };

  const viewTrace = async (traceId: string) => {
    setMessage(null);
    if (!await onViewTrace(traceId)) setMessage("This trace isn't stored, so it can't be opened.");
  };

  const back = <Link href={pathFor("issues")} className="fd-back">← Back to Issues</Link>;
  const issue = request.data;

  if (!issue) {
    return (
      <div>
        {back}
        {request.loading ? <Loading /> : request.error?.status === 404
          ? (
            <Empty
              title="Issue not found"
              body="It may belong to another project. Switch projects in the menu and open it again."
            />
          )
          : request.error && (
            <LoadError what="this issue" error={request.error} onRetry={request.reload} />
          )}
      </div>
    );
  }

  const event = issue.latestEvent;
  const frames = event?.stacktrace?.frames ?? [];
  const crumbs = event?.breadcrumbs ?? [];
  const tags = Object.entries(event?.tags ?? {});
  const contexts = Object.entries(event?.contexts ?? {});
  const user = event?.user;
  const userFacts: Fact[] = user
    ? [["ID", user.id], ["Email", user.email], ["Username", user.username], [
      "IP address",
      user.ip_address,
    ]]
    : [];

  return (
    <div>
      {back}
      <header style={{ marginBottom: 28 }}>
        <h1 className="fd-h1">{issue.title}</h1>
        {issue.culprit && (
          <p className="fd-sub fd-mono" style={{ overflowWrap: "anywhere" }}>{issue.culprit}</p>
        )}
        <div
          style={{
            display: "flex",
            flexWrap: "wrap",
            alignItems: "center",
            gap: 10,
            marginTop: 16,
          }}
        >
          {issue.status === "resolved"
            ? <Button disabled={busy} onClick={() => run("unresolve")}>Reopen</Button>
            : (
              <>
                <Button variant="primary" disabled={busy} onClick={() => run("resolve")}>
                  Resolve
                </Button>
                <Button disabled={busy} onClick={() => run("resolve-next")}>
                  Resolve in next release
                </Button>
              </>
            )}
          {issue.traceId && <Button onClick={() => viewTrace(issue.traceId!)}>View trace →</Button>}
          <LevelBadge level={issue.level} />
          {issue.status === "resolved" && <Badge tone="success">Resolved</Badge>}
          {issue.regressed && <Badge tone="danger">Regressed</Badge>}
        </div>
        <div role="status" className="fd-tone-danger">
          {message && <p style={{ margin: "12px 0 0" }}>{message}</p>}
        </div>
      </header>

      <div className="fd-detail">
        <div style={{ minWidth: 0 }}>
          {!issue.eventDataRetained
            ? (
              <Section title="Event details">
                <p className="fd-muted" style={{ margin: 0 }}>
                  Detailed event data is no longer retained for this issue.
                </p>
              </Section>
            )
            : (
              <>
                <Section title="Stack trace">
                  {frames.length > 0
                    ? <StackTrace frames={frames} />
                    : <p className="fd-muted">No stack trace recorded for this event.</p>}
                </Section>
                <Section title="Breadcrumbs">
                  {crumbs.length > 0
                    ? <Breadcrumbs crumbs={crumbs} />
                    : <p className="fd-muted">No breadcrumbs recorded.</p>}
                </Section>
              </>
            )}

          {contexts.length > 0 && (
            <Section title="Contexts">
              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: "repeat(auto-fill, minmax(min(100%, 260px), 1fr))",
                  gap: 16,
                }}
              >
                {contexts.map(([name, value]) => (
                  <div key={name} className="fd-card fd-card-pad">
                    <h3 style={{ margin: "0 0 10px", fontSize: 15 }}>{name}</h3>
                    {value && typeof value === "object" && !Array.isArray(value)
                      ? (
                        <Facts
                          facts={Object.entries(value).map(([k, v]) => [k, formatValue(v)])}
                        />
                      )
                      : formatValue(value)}
                  </div>
                ))}
              </div>
            </Section>
          )}

          {issue.feedback.length > 0 && (
            <Section title="User feedback">
              <div className="fd-card">
                {issue.feedback.map((item) => (
                  <div key={item.id} className="fd-row" style={{ padding: "14px 20px" }}>
                    <div style={{ overflowWrap: "anywhere" }}>{item.message}</div>
                    <div className="fd-muted" style={{ marginTop: 4 }}>
                      {[item.name ?? "Anonymous", item.contactEmail].filter(Boolean).join(", ")},
                      {" "}
                      <TimeAgo value={item.receivedAt} />
                    </div>
                  </div>
                ))}
              </div>
            </Section>
          )}
        </div>

        <aside aria-label="Issue facts">
          <div className="fd-card fd-card-pad fd-section">
            <h2 className="fd-h2">Events per day</h2>
            <Trend points={issue.trend} height={72} detailed />
          </div>
          <div className="fd-card fd-card-pad fd-section">
            <h2 className="fd-h2">Details</h2>
            <Facts
              facts={[
                ["Events", formatCount(issue.eventCount)],
                ["Last seen", <TimeAgo key="last" value={issue.lastSeen} />],
                ["First seen", <TimeAgo key="first" value={issue.firstSeen} />],
                ["Environment", issue.environment],
                ["Release", issue.release],
              ]}
            />
          </div>
          {userFacts.some(([, value]) => value) && (
            <div className="fd-card fd-card-pad fd-section">
              <h2 className="fd-h2">User</h2>
              <Facts facts={userFacts} />
            </div>
          )}
          {tags.length > 0 && (
            <div className="fd-card fd-card-pad fd-section">
              <h2 className="fd-h2">Tags</h2>
              <Facts facts={tags.map(([k, v]) => [k, formatValue(v)])} />
            </div>
          )}
          {issue.suspectCommit && (
            <div className="fd-card fd-card-pad fd-section">
              <h2 className="fd-h2">Suspect commit</h2>
              <div style={{ overflowWrap: "anywhere" }}>{issue.suspectCommit.message}</div>
              <div className="fd-muted" style={{ marginTop: 6 }}>
                {issue.suspectCommit.author},{" "}
                <a href={issue.suspectCommit.url} target="_blank" rel="noreferrer">
                  {issue.suspectCommit.sha.slice(0, 7)}
                </a>
              </div>
            </div>
          )}
        </aside>
      </div>
    </div>
  );
}
