import { useState } from "react";
import { formatAbsolute } from "../lib/format.ts";
import { Button, Facts } from "../ui/ui.tsx";
import { formatValue } from "./StackTrace.tsx";
import { TraceButton } from "./TraceButton.tsx";

export interface LogRecord {
  timestamp: string;
  level: string;
  body: string;
  attributes?: Record<string, unknown>;
  traceId?: string | null;
}

const LEVEL_TONE: Record<string, string> = {
  info: "fd-tone-info",
  warn: "fd-tone-warning",
  error: "fd-tone-danger",
  fatal: "fd-tone-danger",
};

type OnViewTrace = (traceId: string) => Promise<boolean>;

function LogLine({ line, onViewTrace }: { line: LogRecord; onViewTrace?: OnViewTrace }) {
  const [open, setOpen] = useState(false);
  const attributes = Object.entries(line.attributes ?? {});
  return (
    <li className="fd-row fd-log">
      <div className="fd-log-line">
        <time className="fd-muted">{formatAbsolute(line.timestamp)}</time>
        <span className={`fd-mono ${LEVEL_TONE[line.level] ?? "fd-muted"}`}>{line.level}</span>
        <span className="fd-log-body">{line.body}</span>
        <span className="fd-actions">
          {attributes.length > 0 && (
            <Button
              variant="quiet"
              className="fd-button-small"
              aria-expanded={open}
              onClick={() => setOpen(!open)}
            >
              {open ? "Hide details" : "Details"}
            </Button>
          )}
          {line.traceId && onViewTrace && (
            <TraceButton traceId={line.traceId} onViewTrace={onViewTrace} />
          )}
        </span>
      </div>
      {open && (
        <div className="fd-log-facts">
          <Facts facts={attributes.map(([key, value]) => [key, formatValue(value)])} />
        </div>
      )}
    </li>
  );
}

// `keys` identify lines that move while new ones arrive above them.
export function LogList(
  { lines, keys, onViewTrace }: {
    lines: LogRecord[];
    keys?: number[];
    onViewTrace?: OnViewTrace;
  },
) {
  return (
    <ul className="fd-card fd-list">
      {lines.map((line, i) => (
        <LogLine
          key={keys?.[i] ?? i}
          line={line}
          onViewTrace={onViewTrace}
        />
      ))}
    </ul>
  );
}
