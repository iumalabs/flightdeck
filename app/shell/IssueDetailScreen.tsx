import { useApi, withProject } from "../lib/use-api.ts";
import type { ApiState } from "../lib/use-api.ts";
import { useAction } from "../lib/use-action.ts";
import type { Notice } from "../lib/use-action.ts";
import { formatCount, formatTime } from "../lib/format.ts";
import {
  ActionNotice,
  Badge,
  Button,
  Empty,
  Facts,
  LevelBadge,
  LoadError,
  Section,
  TimeAgo,
} from "../ui/ui.tsx";
import type { Fact } from "../ui/ui.tsx";
import { Trend } from "../ui/Trend.tsx";
import type { TrendPoint } from "../ui/Trend.tsx";
import { formatValue, StackTrace } from "./StackTrace.tsx";
import { EventBar, EventHistory } from "./IssueEvents.tsx";
import type { Breadcrumb, EventDetails, IssueEvent } from "./IssueEvents.tsx";
import { Link } from "../lib/navigation.tsx";
import { newGithubIssueUrl } from "./github-issue.ts";
import { ReleaseName } from "./ReleaseName.tsx";
import { pathFor } from "./paths.ts";
import { DetailPage } from "./DetailPage.tsx";
import { TraceButton } from "./TraceButton.tsx";

interface IssueDetail {
  id: string;
  title: string;
  culprit: string | null;
  level: string;
  eventCount: number;
  firstSeen: string;
  lastSeen: string;
  latestEvent: EventDetails | null;
  latestEventId: string | null;
  latestEventAt: string | null;
  olderEventId: string | null;
  /** False when retention has removed every stored event of this issue. */
  eventDataRetained: boolean;
  suspectCommit: { sha: string; message: string; author: string; url: string } | null;
  traceId: string | null;
  environment: string | null;
  release: string | null;
  repositoryUrl: string | null;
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

type Action = "resolve" | "resolve-next" | "unresolve" | "ignore";

function requestFor(action: Action, issueId: string, projectId: string | null) {
  const issue = `/issues/${encodeURIComponent(issueId)}`;
  switch (action) {
    case "resolve":
      return { path: `${issue}/resolve`, body: { mode: "exact" } };
    case "resolve-next":
      return { path: `${issue}/resolve`, body: { mode: "next-release" } };
    case "unresolve":
      return { path: `${issue}/unresolve`, body: {} };
    case "ignore":
      return {
        path: withProject("/issues/status", projectId),
        body: { ids: [issueId], status: "ignored" },
      };
  }
}

export interface IssueDetailScreenProps {
  issueId: string;
  /** Null for the latest event. */
  eventId: string | null;
  projectId: string | null;
  isAdmin: boolean;
  onViewTrace: (traceId: string) => Promise<boolean>;
}

export function IssueDetailScreen(
  { issueId, eventId, projectId, isAdmin, onViewTrace }: IssueDetailScreenProps,
) {
  const issuePath = `/issues/${encodeURIComponent(issueId)}`;
  const request = useApi<IssueDetail>(withProject(issuePath, projectId));
  const eventRequest = useApi<IssueEvent>(
    eventId && withProject(`${issuePath}/events/${encodeURIComponent(eventId)}`, projectId),
    { keepWithin: issueId },
  );
  const { busy, notice, run } = useAction();

  const act = async (action: Action) => {
    const done = await run(
      { method: "POST", ...requestFor(action, issueId, projectId) },
      { failure: "Couldn't update this issue. Try again." },
    );
    if (done) request.reload();
  };

  return (
    <DetailPage screen="issues" back="Issues" what="issue" request={request}>
      {(issue) => (
        <IssueBody
          issue={issue}
          eventId={eventId}
          eventRequest={eventRequest}
          projectId={projectId}
          isAdmin={isAdmin}
          busy={busy}
          notice={notice}
          onAction={act}
          onViewTrace={onViewTrace}
        />
      )}
    </DetailPage>
  );
}

function IssueBody(
  { issue, eventId, eventRequest, projectId, isAdmin, busy, notice, onAction, onViewTrace }: {
    issue: IssueDetail;
    eventId: string | null;
    eventRequest: ApiState<IssueEvent>;
    projectId: string | null;
    isAdmin: boolean;
    busy: boolean;
    notice: Notice | null;
    onAction: (action: Action) => void;
    onViewTrace: (traceId: string) => Promise<boolean>;
  },
) {
  const latest: IssueEvent | null = issue.latestEventId === null ? null : {
    id: issue.latestEventId,
    receivedAt: issue.latestEventAt ?? issue.lastSeen,
    environment: issue.environment,
    release: issue.release,
    traceId: issue.traceId,
    newerId: null,
    olderId: issue.olderEventId,
    details: issue.latestEvent,
  };
  // The event shown before stays, dimmed, until the chosen one has loaded.
  const shown = eventId === null || eventRequest.loading ? latest : eventRequest.data;
  const switching = eventId !== null && !eventRequest.error && shown?.id !== eventId;
  const event = shown?.details;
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
    <>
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
          {issue.status !== "unresolved"
            ? <Button disabled={busy} onClick={() => onAction("unresolve")}>Reopen</Button>
            : (
              <>
                <Button variant="primary" disabled={busy} onClick={() => onAction("resolve")}>
                  Resolve
                </Button>
                <Button disabled={busy} onClick={() => onAction("resolve-next")}>
                  Resolve in next release
                </Button>
                <Button disabled={busy} onClick={() => onAction("ignore")}>Ignore</Button>
              </>
            )}
          {shown?.traceId && (
            <TraceButton key={shown.traceId} traceId={shown.traceId} onViewTrace={onViewTrace} />
          )}
          {issue.repositoryUrl && (
            <a
              className="fd-button"
              href={newGithubIssueUrl(issue.repositoryUrl, {
                ...issue,
                environment: shown?.environment ?? null,
                release: shown?.release ?? null,
                frames,
                url: `${location.origin}${withProject(pathFor("issues", issue.id), projectId)}`,
              })}
              target="_blank"
              rel="noreferrer"
              title="Opens a filled-in form on GitHub. Nothing is created until you submit it."
            >
              Create GitHub issue
            </a>
          )}
          {!issue.repositoryUrl && isAdmin && (
            <Link
              className="fd-button"
              href={pathFor("settings", "integrations")}
              title="Choose the repository, and you can create GitHub issues from here."
            >
              Connect GitHub
            </Link>
          )}
          <LevelBadge level={issue.level} />
          {issue.status === "resolved" && <Badge tone="success">Resolved</Badge>}
          {issue.status === "ignored" && <Badge>Ignored</Badge>}
          {issue.regressed && <Badge tone="danger">Regressed</Badge>}
        </div>
        {issue.status === "ignored" && (
          <p className="fd-muted" style={{ margin: "12px 0 0" }}>
            New events are still counted, but this issue stays out of the unresolved list and sends
            no alerts until you reopen it.
          </p>
        )}
        <ActionNotice notice={notice} />
      </header>

      {shown && <EventBar issueId={issue.id} event={shown} />}
      {eventId && eventRequest.error && (
        eventRequest.error.status === 404
          ? (
            <Empty
              title="This event is no longer stored"
              body="Events are deleted after 90 days."
              action={<Link href={pathFor("issues", issue.id)}>Show the latest event</Link>}
            />
          )
          : (
            <LoadError
              what="this event"
              error={eventRequest.error}
              onRetry={eventRequest.reload}
            />
          )
      )}
      <div
        className={`fd-detail${switching ? " fd-switching" : ""}`}
        aria-busy={switching || undefined}
      >
        <div style={{ minWidth: 0 }}>
          {/* An event that could not be loaded is reported above. */}
          {!shown && issue.eventDataRetained
            ? null
            : !issue.eventDataRetained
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

          {issue.eventDataRetained && (
            <EventHistory issueId={issue.id} projectId={projectId} currentId={shown?.id ?? null} />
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
                ["Environment", shown?.environment],
                [
                  "Release",
                  shown?.release && (
                    <ReleaseName version={shown.release} repositoryUrl={issue.repositoryUrl} />
                  ),
                ],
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
    </>
  );
}
