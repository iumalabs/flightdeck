import type { CSSProperties } from "react";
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
import { timeAxis } from "./time-axis.ts";
import { ReleaseName } from "./ReleaseName.tsx";

interface TransactionDetail {
  id: string;
  traceId: string;
  name: string;
  op: string | null;
  durationMs: number;
  startedAt: string;
  startTimestamp: number;
  release: { version: string; id: string | null } | null;
  environment: string | null;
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
            {trace.release && (
              <>
                {" "}· Release {trace.release.id
                  ? (
                    <Link href={pathFor("releases", trace.release.id)} className="fd-mono">
                      <ReleaseName version={trace.release.version} />
                    </Link>
                  )
                  : (
                    <span className="fd-mono">
                      <ReleaseName version={trace.release.version} />
                    </span>
                  )}
              </>
            )}
            {trace.environment && <>{" "}· {trace.environment}</>}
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
        <Waterfall trace={trace} spans={spans} />
      </Section>
      {trace.logs.length > 0 && (
        <Section title="Logs during this trace">
          <LogList lines={trace.logs} />
        </Section>
      )}
    </>
  );
}

function Waterfall({ trace, spans }: { trace: TransactionDetail; spans: LayoutSpan[] }) {
  const axis = timeAxis(trace.durationMs);
  return (
    <div className="fd-card" style={{ "--tick": `${axis.stepPercent}%` } as CSSProperties}>
      <div className="fd-span fd-span-axis" aria-hidden="true">
        <div>Span</div>
        <div className="fd-span-track">
          {axis.ticks.map(({ percent, label }) => (
            <span
              key={label}
              style={percent > 90 ? { right: `${100 - percent}%` } : { left: `${percent}%` }}
              data-side={percent > 90 ? "end" : percent < 1 ? "start" : undefined}
            >
              {label}
            </span>
          ))}
        </div>
        <div className="fd-span-times">
          <span>Start</span>
          <span>Duration</span>
        </div>
      </div>
      <ul className="fd-list">
        <SpanRow
          op={trace.op}
          name="Whole trace"
          depth={0}
          startMs={0}
          durationMs={trace.durationMs}
          left={0}
          width={100}
        />
        {spans.map((span) => (
          <SpanRow
            key={span.spanId}
            op={span.op}
            name={span.description}
            depth={span.depth}
            status={span.status}
            startMs={(span.startTimestamp - trace.startTimestamp) * 1000}
            durationMs={(span.timestamp - span.startTimestamp) * 1000}
            left={span.leftPercent}
            width={span.widthPercent}
          />
        ))}
      </ul>
      {spans.length === 0 && (
        <p className="fd-muted" style={{ margin: 0, padding: "12px 20px" }}>
          This trace recorded no spans of its own.
        </p>
      )}
    </div>
  );
}

// Deep trees keep some room for the name.
const MAX_INDENT = 8;

function SpanRow(
  { op, name, depth, status, startMs, durationMs, left, width }: {
    op?: string | null;
    name?: string | null;
    depth: number;
    status?: string | null;
    startMs: number;
    durationMs: number;
    left: number;
    width: number;
  },
) {
  const failed = Boolean(status && status !== "ok");
  const start = `${startMs < 0 ? "−" : "+"}${formatDuration(Math.abs(startMs))}`;
  return (
    <li
      className={`fd-row fd-span${failed ? " fd-span-failed" : ""}${
        depth === 0 ? " fd-span-root" : ""
      }`}
    >
      <div
        className="fd-truncate"
        style={{ paddingLeft: Math.min(depth, MAX_INDENT) * 14 }}
        title={name ?? undefined}
      >
        <span className="fd-mono fd-muted">{op ?? "span"}</span>{" "}
        {name && <span className="fd-mono">{name}</span>}
      </div>
      <div className="fd-span-track" aria-hidden="true">
        <div className="fd-span-bar" style={{ left: `${left}%`, width: `${width}%` }} />
      </div>
      <div className="fd-span-times">
        <span className="fd-muted">
          <span className="fd-sr">Starts at</span> {start}
        </span>
        <span>
          <span className="fd-sr">, takes</span> {formatDuration(durationMs)}
        </span>
        {failed && <div className="fd-tone-danger">{status}</div>}
      </div>
    </li>
  );
}
