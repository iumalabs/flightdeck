import { useApi, withProject } from "../lib/use-api.ts";
import { Link } from "../lib/navigation.tsx";
import { plural } from "../lib/format.ts";
import {
  Badge,
  Empty,
  Facts,
  LoadError,
  Loading,
  PageHeader,
  Section,
  TimeAgo,
} from "../ui/ui.tsx";
import { DetailPage } from "./DetailPage.tsx";
import { pathFor } from "./paths.ts";

interface FeedbackListItem {
  id: string;
  message: string;
  name: string | null;
  contactEmail: string | null;
  source: string;
  issueId: string | null;
  receivedAt: string;
}

interface FeedbackDetail extends Omit<FeedbackListItem, "issueId"> {
  url: string | null;
  issue: { id: string; title: string } | null;
}

const SOURCE_LABEL: Record<string, string> = {
  widget: "Widget",
  crash_report_dialog: "Crash dialog",
};

export function FeedbackScreen({ projectId }: { projectId: string | null }) {
  const request = useApi<{ feedback: FeedbackListItem[] }>(withProject("/feedback", projectId));
  const items = request.data?.feedback ?? [];

  const renderList = () => {
    if (request.loading) return <Loading rows={6} />;
    if (request.error) {
      return <LoadError what="feedback" error={request.error} onRetry={request.reload} />;
    }
    if (items.length === 0) {
      return (
        <Empty
          title="No feedback yet"
          body="Messages people send from your app's feedback widget or crash dialog are listed here, next to the issue they ran into."
          action={<Link href={pathFor("setup")}>Set up an SDK</Link>}
        />
      );
    }
    return (
      <ul className="fd-card fd-list">
        {items.map((item) => (
          <li key={item.id} className="fd-row">
            <Link href={pathFor("feedback", item.id)} className="fd-list-link">
              <div className="fd-truncate" style={{ fontWeight: 600 }}>{item.message}</div>
              <div className="fd-issue-meta">
                <Badge>{SOURCE_LABEL[item.source] ?? item.source}</Badge>
                {item.issueId && <Badge tone="info">Linked to an issue</Badge>}
                <span>{item.name ?? item.contactEmail ?? "Anonymous"}</span>
                <TimeAgo value={item.receivedAt} />
              </div>
            </Link>
          </li>
        ))}
      </ul>
    );
  };

  return (
    <div>
      <PageHeader
        title="Feedback"
        subtitle={items.length > 0 ? plural(items.length, "message") : undefined}
      />
      {renderList()}
    </div>
  );
}

export function FeedbackDetailScreen(
  { feedbackId, projectId }: { feedbackId: string; projectId: string | null },
) {
  const request = useApi<FeedbackDetail>(
    withProject(`/feedback/${encodeURIComponent(feedbackId)}`, projectId),
  );
  return (
    <DetailPage screen="feedback" back="Feedback" what="message" request={request}>
      {(feedback) => (
        <>
          <PageHeader
            title={`Message from ${feedback.name ?? "an anonymous user"}`}
            subtitle={<TimeAgo value={feedback.receivedAt} />}
          />
          <div className="fd-detail">
            <div style={{ minWidth: 0 }}>
              <div
                className="fd-card fd-card-pad fd-section"
                style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}
              >
                {feedback.message}
              </div>
              {feedback.issue && (
                <Section title="Linked issue">
                  <div className="fd-card fd-list">
                    <Link
                      href={pathFor("issues", feedback.issue.id)}
                      className="fd-list-link"
                      style={{ fontWeight: 600, overflowWrap: "anywhere" }}
                    >
                      {feedback.issue.title}
                    </Link>
                  </div>
                </Section>
              )}
            </div>
            <aside aria-label="Message facts" className="fd-card fd-card-pad">
              <Facts
                facts={[
                  ["Email", feedback.contactEmail],
                  ["Sent from", SOURCE_LABEL[feedback.source] ?? feedback.source],
                  // Plain text: the address was typed or forged by whoever sent the message.
                  ["Page", feedback.url],
                ]}
              />
            </aside>
          </div>
        </>
      )}
    </DetailPage>
  );
}
