import type { ReactNode } from "react";
import type { Session } from "../lib/use-session.ts";
import { useApi, withProject } from "../lib/use-api.ts";
import type { ApiState } from "../lib/use-api.ts";
import { Link } from "../lib/navigation.tsx";
import { formatCount, parseUtc, plural } from "../lib/format.ts";
import { Badge, Empty, LoadError, Loading, PageHeader, Section } from "../ui/ui.tsx";
import { Trend } from "../ui/Trend.tsx";
import type { TrendPoint } from "../ui/Trend.tsx";
import { IssueList } from "./IssueRow.tsx";
import type { Issue } from "./IssueRow.tsx";
import { pathFor } from "./paths.ts";

interface Check {
  id: string;
  name: string;
  status: string;
}

interface Release {
  id: string;
  version: string;
}

const DAY_MS = 86_400_000;

function sumTrends(issues: Issue[]): TrendPoint[] {
  return (issues[0]?.trend ?? []).map((point, i) => ({
    date: point.date,
    count: issues.reduce((sum, issue) => sum + (issue.trend[i]?.count ?? 0), 0),
  }));
}

function Tile(
  { href, label, value, note }: { href: string; label: string; value: string; note?: ReactNode },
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
function valueOf<T>(state: ApiState<T>, read: (data: T) => string): string {
  return state.data ? read(state.data) : state.loading ? "…" : "–";
}

export interface OverviewScreenProps {
  session: Session;
  project: { id: string; name: string } | null;
}

export function OverviewScreen({ session, project }: OverviewScreenProps) {
  const projectId = project?.id ?? null;
  const issuesRequest = useApi<{ issues: Issue[] }>(withProject("/issues?status=all", projectId));
  const checksRequest = useApi<{ checks: Check[] }>(withProject("/checks", projectId));
  const releasesRequest = useApi<{ releases: Release[] }>(withProject("/releases", projectId));
  const feedbackRequest = useApi<{ feedback: unknown[] }>(withProject("/feedback", projectId));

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
  if (issuesRequest.loading) {
    return (
      <div>
        {header}
        <Loading />
      </div>
    );
  }
  if (!issuesRequest.data) {
    return (
      <div>
        {header}
        {issuesRequest.error && (
          <LoadError what="issues" error={issuesRequest.error} onRetry={issuesRequest.reload} />
        )}
      </div>
    );
  }

  const issues = issuesRequest.data.issues;
  const unresolved = issues.filter((issue) => issue.status === "unresolved");
  const regressed = unresolved.filter((issue) => issue.regressed);
  const fresh = unresolved.filter((issue) =>
    Date.now() - parseUtc(issue.firstSeen).getTime() < DAY_MS
  );
  const checks = checksRequest.data?.checks ?? [];
  const down = checks.filter((check) => check.status === "down");
  const trend = sumTrends(issues);

  const problems: ReactNode[] = [
    ...down.map((check) => (
      <Link key={check.id} href={pathFor("uptime", check.id)}>{check.name} is down</Link>
    )),
    ...(regressed.length > 0
      ? [
        <Link key="regressed" href={pathFor("issues")}>
          {plural(regressed.length, "resolved issue")} came back
        </Link>,
      ]
      : []),
    ...(fresh.length > 0
      ? [
        <Link key="new" href={pathFor("issues")}>
          {plural(fresh.length, "new issue")} in the last 24 hours
        </Link>,
      ]
      : []),
  ];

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
        : issues.length > 0 && allClear && (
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
          value={formatCount(unresolved.length)}
          note={`${plural(issues.length, "issue")} in total`}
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
          value={valueOf(releasesRequest, ({ releases }) => releases[0]?.version ?? "None")}
        />
        <Tile
          href={pathFor("feedback")}
          label="Feedback messages"
          value={valueOf(feedbackRequest, ({ feedback }) => formatCount(feedback.length))}
        />
      </div>

      {issues.length === 0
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
            <div className="fd-columns">
              <Section title="Recent unresolved issues">
                {unresolved.length > 0
                  ? (
                    <>
                      <IssueList issues={unresolved.slice(0, 5)} />
                      <p>
                        <Link href={pathFor("issues")}>See every issue</Link>
                      </p>
                    </>
                  )
                  : <p className="fd-muted">Every issue is resolved.</p>}
              </Section>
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
            </div>
          </>
        )}
    </div>
  );
}
