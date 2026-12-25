import { Link } from "../lib/navigation.tsx";
import { formatCount } from "../lib/format.ts";
import { Badge, LevelBadge, TimeAgo } from "../ui/ui.tsx";
import { Trend } from "../ui/Trend.tsx";
import type { TrendPoint } from "../ui/Trend.tsx";
import { pathFor } from "./paths.ts";

export interface Issue {
  id: string;
  title: string;
  culprit: string | null;
  level: string;
  eventCount: number;
  firstSeen: string;
  lastSeen: string;
  status: string;
  regressed: boolean;
  environment: string | null;
  trend: TrendPoint[];
}

export interface IssueSelection {
  selected: ReadonlySet<string>;
  onToggle: (id: string) => void;
}

function IssueRow({ issue, selection }: { issue: Issue; selection?: IssueSelection }) {
  return (
    <li className={`fd-row${selection ? " fd-selectable" : ""}`}>
      {selection && (
        <label className="fd-check">
          <input
            type="checkbox"
            aria-label={`Select ${issue.title}`}
            checked={selection.selected.has(issue.id)}
            onChange={() => selection.onToggle(issue.id)}
          />
        </label>
      )}
      <Link href={pathFor("issues", issue.id)} className="fd-issue">
        <div style={{ minWidth: 0 }}>
          <div className="fd-issue-title fd-truncate">{issue.title}</div>
          <div className="fd-issue-meta">
            <LevelBadge level={issue.level} />
            {issue.regressed && <Badge tone="danger">Regressed</Badge>}
            {issue.status === "resolved" && <Badge tone="success">Resolved</Badge>}
            {issue.status === "ignored" && <Badge>Ignored</Badge>}
            {issue.environment && <Badge>{issue.environment}</Badge>}
            <span>
              Last seen <TimeAgo value={issue.lastSeen} />
            </span>
            {issue.culprit && (
              <span className="fd-mono fd-truncate" style={{ fontSize: 13, maxWidth: "100%" }}>
                {issue.culprit}
              </span>
            )}
          </div>
        </div>
        <div className="fd-issue-trend">
          <Trend points={issue.trend} />
        </div>
        <div className="fd-issue-count">
          <strong>{formatCount(issue.eventCount)}</strong>
          <div className="fd-muted" style={{ fontSize: 13 }}>
            {issue.eventCount === 1 ? "event" : "events"}
          </div>
        </div>
      </Link>
    </li>
  );
}

export function IssueList(
  { issues, selection }: { issues: Issue[]; selection?: IssueSelection },
) {
  return (
    <ul
      className="fd-card"
      style={{ listStyle: "none", margin: 0, padding: 0, overflow: "hidden" }}
    >
      {issues.map((issue) => <IssueRow key={issue.id} issue={issue} selection={selection} />)}
    </ul>
  );
}
