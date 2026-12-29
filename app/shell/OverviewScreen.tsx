import type { ReactNode } from "react";
import type { Session } from "../lib/use-session.ts";
import { useApi, withProject } from "../lib/use-api.ts";
import type { ApiState } from "../lib/use-api.ts";
import { Link } from "../lib/navigation.tsx";
import { formatCount, formatDuration, formatPercent, plural } from "../lib/format.ts";
import { Badge, Empty, LoadError, Loading, PageHeader, Section, TimeAgo } from "../ui/ui.tsx";
import { Trend } from "../ui/Trend.tsx";
import type { TrendPoint } from "../ui/Trend.tsx";
import { IssueList } from "./IssueRow.tsx";
import type { Issue } from "./IssueRow.tsx";
import { ReleaseName } from "./ReleaseName.tsx";
import { MonitorSuggestion } from "./UptimeScreen.tsx";
import type { Checks } from "./UptimeScreen.tsx";
import { pathFor } from "./paths.ts";

interface Check {
  id: string;
  name: string;
  status: string;
}

interface Release {
  id: string;
  version: string;
  firstSeen: string;
  crashFreeSessionRate: number | null;
}

interface Operation {
  name: string;
  p95Ms: number;
  latestTransactionId: string;
}

interface Feedback {
  id: string;
  message: string;
  name: string | null;
  contactEmail: string | null;
  receivedAt: string;
}

interface IssueSummary {
  total: number;
  unresolved: number;
  regressed: number;
  fresh: number;
  trend: TrendPoint[];
}

function Tile(
  { href, label, value, note }: { href: string; label: string; value: ReactNode; note?: ReactNode },
) {
  return (
    <Link href={href} className="fd-card fd-tile">
      <div className="fd-muted">{label}</div>
      <div className="fd-tile-value fd-truncate">{value}</div>
      <div className="fd-muted" style={{ minHeight: 21 }}>{note}</div>
    </Link>
  );
}

// A failed secondary request shows as a dash, never as zero.
function valueOf<T>(state: ApiState<T>, read: (data: T) => ReactNode): ReactNode {
  return state.data ? read(state.data) : state.loading ? "…" : "–";
}

export interface OverviewScreenProps {
  session: Session;
  project: { id: string; name: string } | null;
}

export function OverviewScreen({ session, project }: OverviewScreenProps) {
  const projectId = project?.id ?? null;
  const summaryRequest = useApi<IssueSummary>(
    project && withProject("/issues/summary", projectId),
  );
  const recentRequest = useApi<{ issues: Issue[] }>(withProject("/issues?limit=5", projectId));
  const checksRequest = useApi<Checks<Check>>(withProject("/checks", projectId));
  const releasesRequest = useApi<{ releases: Release[] }>(withProject("/releases", projectId));
  const feedbackRequest = useApi<{ feedback: Feedback[] }>(withProject("/feedback", projectId));
  const tracesRequest = useApi<{ operations: Operation[] }>(
    withProject("/traces?limit=5", projectId),
  );

  const header = (
    <PageHeader
      title={`Welcome, ${session.email.split("@")[0]}`}
      subtitle={project ? `What is happening in ${project.name}` : undefined}
    />
  );

  if (!project) {
    return (
      <div>
        {header}
        <Empty
          title="Create your first project"
          body="A project gives you the DSN that your app's SDK sends data to."
          action={<Link href={pathFor("settings")}>Go to project settings</Link>}
        />
      </div>
    );
  }
  if (summaryRequest.loading) {
    return (
      <div>
        {header}
        <Loading />
      </div>
    );
  }
  if (!summaryRequest.data) {
    return (
      <div>
        {header}
        {summaryRequest.error && (
          <LoadError what="issues" error={summaryRequest.error} onRetry={summaryRequest.reload} />
        )}
      </div>
    );
  }

  const { total, unresolved, regressed, fresh, trend } = summaryRequest.data;
  const checks = checksRequest.data?.checks ?? [];
  const down = checks.filter((check) => check.status === "down");
  const suggested = checksRequest.data?.suggestedTarget;

  const problems: ReactNode[] = [
    ...down.map((check) => (
      <Link key={check.id} href={pathFor("uptime", check.id)}>{check.name} is down</Link>
    )),
    ...(regressed > 0
      ? [
        <Link key="regressed" href={pathFor("issues")}>
          {plural(regressed, "resolved issue")} came back
        </Link>,
      ]
      : []),
    ...(fresh > 0
      ? [
        <Link key="new" href={pathFor("issues")}>
          {plural(fresh, "new issue")} in the last 24 hours
        </Link>,
      ]
      : []),
  ];

  const latestRelease = releasesRequest.data?.releases[0];
  const crashFree = latestRelease?.crashFreeSessionRate ?? null;
  const operations = tracesRequest.data?.operations ?? [];
  const messages = (feedbackRequest.data?.feedback ?? []).slice(0, 3);

  const allClear = checksRequest.data !== null;

  return (
    <div>
      {header}

      {problems.length > 0
        ? (
          <div className="fd-banner fd-banner-danger">
            <strong>Needs attention</strong>
            {problems}
          </div>
        )
        : total > 0 && allClear && (
          <div className="fd-banner">
            <strong>Nothing new</strong>
            <span style={{ color: "var(--fg2)" }}>
              No new or returning issues in the last 24 hours, and no check is down.
            </span>
          </div>
        )}

      <div className="fd-tiles">
        <Tile
          href={pathFor("issues")}
          label="Unresolved issues"
          value={formatCount(unresolved)}
          note={`${plural(total, "issue")} in total`}
        />
        <Tile
          href={pathFor("uptime")}
          label="Uptime checks"
          value={valueOf(checksRequest, ({ checks }) => formatCount(checks.length))}
          note={down.length > 0
            ? <span className="fd-tone-danger">{formatCount(down.length)} down</span>
            : checks.length > 0
            ? "None down"
            : undefined}
        />
        <Tile
          href={pathFor("releases")}
          label="Latest release"
          value={valueOf(
            releasesRequest,
            () => latestRelease ? <ReleaseName version={latestRelease.version} /> : "None",
          )}
          note={latestRelease && (
            <>
              First seen <TimeAgo value={latestRelease.firstSeen} />
              {crashFree !== null && `, ${formatPercent(crashFree)} crash-free sessions`}
            </>
          )}
        />
        <Tile
          href={pathFor("feedback")}
          label="Feedback messages"
          value={valueOf(feedbackRequest, ({ feedback }) => formatCount(feedback.length))}
        />
      </div>

      <div className="fd-columns">
        <div>
          {total === 0
            ? (
              <Empty
                title="No errors received yet"
                body="Add the SDK to your app and send a test error. It shows up here within seconds."
                action={<Link href={pathFor("setup")}>Install an SDK</Link>}
              />
            )
            : (
              <>
                <Section title="Error events per day">
                  <div className="fd-card fd-card-pad">
                    <Trend points={trend} height={120} detailed />
                  </div>
                </Section>
                <Section title="Recent unresolved issues">
                  {recentRequest.data
                    ? unresolved > 0
                      ? (
                        <>
                          <IssueList issues={recentRequest.data.issues} />
                          <p>
                            <Link href={pathFor("issues")}>See every issue</Link>
                          </p>
                        </>
                      )
                      : <p className="fd-muted">There are no unresolved issues.</p>
                    : recentRequest.error
                    ? (
                      <LoadError
                        what="issues"
                        error={recentRequest.error}
                        onRetry={recentRequest.reload}
                      />
                    )
                    : <Loading />}
                </Section>
              </>
            )}
        </div>
        <div>
          <Section title="Uptime status">
            {checks.length > 0
              ? (
                <div className="fd-card">
                  {[...down, ...checks.filter((check) => check.status !== "down")].slice(0, 8)
                    .map((check) => (
                      <div
                        key={check.id}
                        className="fd-row fd-user-row"
                        style={{ padding: "12px 16px" }}
                      >
                        <Link href={pathFor("uptime", check.id)} className="fd-truncate">
                          {check.name}
                        </Link>
                        <Badge
                          dot
                          tone={check.status === "down"
                            ? "danger"
                            : check.status === "up"
                            ? "success"
                            : "neutral"}
                        >
                          {check.status}
                        </Badge>
                      </div>
                    ))}
                </div>
              )
              : suggested
              ? (
                <div className="fd-card fd-card-pad">
                  <p style={{ marginTop: 0, overflowWrap: "anywhere" }}>
                    Nothing is monitored yet. Errors in this project come from{" "}
                    <span className="fd-mono">{suggested}</span>. Check it every minute?
                  </p>
                  <MonitorSuggestion
                    key={project.id}
                    projectId={projectId}
                    target={suggested}
                    onAdded={checksRequest.reload}
                  />
                </div>
              )
              : (
                <p className="fd-muted" style={{ marginTop: 0 }}>
                  {checksRequest.error
                    ? "Couldn't load uptime checks."
                    : checksRequest.loading
                    ? "Loading…"
                    : <Link href={pathFor("uptime")}>Add an uptime check</Link>}
                </p>
              )}
          </Section>
          {/* Left out when a project does not send this data. */}
          {operations.length > 0 && (
            <Section title="Slowest operations">
              <ul className="fd-card fd-list">
                {operations.map((operation) => (
                  <li key={operation.name} className="fd-row">
                    <Link
                      href={pathFor("traces", operation.latestTransactionId)}
                      className="fd-list-link fd-user-row fd-compact"
                    >
                      <span className="fd-truncate" title={operation.name}>{operation.name}</span>
                      <span className="fd-num">{formatDuration(operation.p95Ms)}</span>
                    </Link>
                  </li>
                ))}
              </ul>
              <p className="fd-muted">
                95 of 100 calls in the last 24 hours were faster.{" "}
                <Link href={pathFor("traces")}>See all traces</Link>
              </p>
            </Section>
          )}
          {messages.length > 0 && (
            <Section title="Latest feedback">
              <ul className="fd-card fd-list">
                {messages.map((message) => (
                  <li key={message.id} className="fd-row">
                    <Link
                      href={pathFor("feedback", message.id)}
                      className="fd-list-link fd-compact"
                    >
                      <div className="fd-truncate">{message.message}</div>
                      <div className="fd-issue-meta">
                        <span className="fd-truncate">
                          {message.name ?? message.contactEmail ?? "Anonymous"}
                        </span>
                        <TimeAgo value={message.receivedAt} />
                      </div>
                    </Link>
                  </li>
                ))}
              </ul>
            </Section>
          )}
        </div>
      </div>
    </div>
  );
}
