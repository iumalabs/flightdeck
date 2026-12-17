import { layoutWaterfall } from "../../worker/modules/ingest/waterfall-layout.ts";
import type { LayoutSpan, RawSpan } from "../../worker/modules/ingest/waterfall-layout.ts";
import { useApi, withProject } from "../lib/use-api.ts";
import { Link } from "../lib/navigation.tsx";
import { formatDuration } from "../lib/format.ts";
import { Empty, LevelBadge, PageHeader, Section, TimeAgo } from "../ui/ui.tsx";
import { DetailPage } from "./DetailPage.tsx";
import { LogList } from "./LogLine.tsx";
import type { LogRecord } from "./LogLine.tsx";
import { pathFor } from "./paths.ts";

interface TransactionDetail {
  id: string;
  traceId: string;
  name: string;
  op: string | null;
  durationMs: number;
  startedAt: string;
  startTimestamp: number;
  spans: RawSpan[];
  linkedErrors: { issueId: string; title: string; level: string }[];
  logs: LogRecord[];
}

// The response type is a compile-time claim. This checks the fields the waterfall geometry reads, so
// that a renamed field is reported instead of drawing bars at NaN (issue #79).
function canDraw(data: TransactionDetail): boolean {
  return typeof data.startTimestamp === "number" && typeof data.durationMs === "number" &&
    Array.isArray(data.spans) &&
    data.spans.every((span) =>
      typeof span?.spanId === "string" && typeof span.startTimestamp === "number" &&
      typeof span.timestamp === "number"
    );
}

export function TraceDetailScreen(
  { transactionId, projectId }: { transactionId: string; projectId: string | null },
) {
  const request = useApi<TransactionDetail>(
    withProject(`/traces/${encodeURIComponent(transactionId)}`, projectId),
  );
  return (
    <DetailPage screen="traces" back="Traces" what="trace" request={request}>
      {(trace) =>
        canDraw(trace)
          ? <TraceBody trace={trace} />
          : <Empty title="Couldn't read this trace" body="Its data has an unexpected format." />}
    </DetailPage>
  );
}

function TraceBody({ trace }: { trace: TransactionDetail }) {
  const spans = layoutWaterfall(
    trace.startTimestamp,
    trace.startTimestamp + trace.durationMs / 1000,
    trace.spans,
  );
  return (
    <>
      <PageHeader
        title={trace.name}
        subtitle={
          <>
            {trace.op && <span className="fd-mono">{trace.op} ·</span>}{" "}
            {formatDuration(trace.durationMs)} · <TimeAgo value={trace.startedAt} />
          </>
        }
      />
      {trace.linkedErrors.length > 0 && (
        <Section title="Errors during this trace">
          <ul className="fd-card fd-list">
            {trace.linkedErrors.map((error) => (
              <li key={error.issueId} className="fd-row">
                <Link href={pathFor("issues", error.issueId)} className="fd-list-link">
                  <div style={{ fontWeight: 600, overflowWrap: "anywhere" }}>{error.title}</div>
                  <div className="fd-issue-meta">
                    <LevelBadge level={error.level} />
                  </div>
                </Link>
              </li>
            ))}
          </ul>
        </Section>
      )}
      <Section title="Waterfall">
        {spans.length === 0
          ? <p className="fd-muted">This trace recorded no spans of its own.</p>
          : (
            <ul className="fd-card fd-list">
              {spans.map((span) => <SpanRow key={span.spanId} span={span} />)}
            </ul>
          )}
      </Section>
      {trace.logs.length > 0 && (
        <Section title="Logs during this trace">
          <LogList lines={trace.logs} />
        </Section>
      )}
    </>
  );
}

// Deep trees keep some room for the name.
const MAX_INDENT = 8;

function SpanRow({ span }: { span: LayoutSpan }) {
  const failed = Boolean(span.status && span.status !== "ok");
  return (
    <li className={`fd-row fd-span${failed ? " fd-span-failed" : ""}`}>
      <div
        className="fd-truncate"
        style={{ paddingLeft: Math.min(span.depth - 1, MAX_INDENT) * 14 }}
        title={span.description ?? undefined}
      >
        <span className="fd-mono fd-muted">{span.op ?? "span"}</span>{" "}
        {span.description && <span className="fd-mono">{span.description}</span>}
      </div>
      <div className="fd-span-track" aria-hidden="true">
        <div
          className="fd-span-bar"
          style={{ left: `${span.leftPercent}%`, width: `${span.widthPercent}%` }}
        />
      </div>
      <div className="fd-num" style={{ textAlign: "right", fontSize: 14 }}>
        {formatDuration((span.timestamp - span.startTimestamp) * 1000)}
        {failed && (
          <div className="fd-tone-danger" style={{ overflowWrap: "anywhere" }}>{span.status}</div>
        )}
      </div>
    </li>
  );
}
