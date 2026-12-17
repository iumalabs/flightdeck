import { useState } from "react";
import { Button } from "../ui/ui.tsx";

export interface StackFrame {
  filename?: string;
  function?: string;
  module?: string;
  lineno?: number;
  colno?: number;
  in_app?: boolean;
  context_line?: string;
  pre_context?: string[];
  post_context?: string[];
  vars?: Record<string, unknown>;
  resolved?: boolean;
}

export function formatValue(value: unknown): string {
  return typeof value === "string" ? value : JSON.stringify(value) ?? "undefined";
}

function location(frame: StackFrame): string {
  const file = frame.filename ?? frame.module ?? "unknown file";
  return [file, frame.lineno, frame.colno].filter((part) => part != null).join(":");
}

function SourceContext({ frame }: { frame: StackFrame }) {
  const before = frame.pre_context ?? [];
  const first = frame.lineno === undefined ? null : frame.lineno - before.length;
  const lines = [...before, frame.context_line ?? "", ...(frame.post_context ?? [])];
  return (
    <div className="fd-code" tabIndex={0} role="group" aria-label="Source code">
      {lines.map((line, i) => (
        <div
          key={i}
          className={`fd-code-line${i === before.length ? " fd-code-current" : ""}`}
        >
          <span>{first === null ? "" : first + i}</span>
          <span>{line}</span>
        </div>
      ))}
    </div>
  );
}

function Frame({ frame, defaultOpen }: { frame: StackFrame; defaultOpen: boolean }) {
  const vars = Object.entries(frame.vars ?? {});
  const hasSource = frame.context_line !== undefined;
  const className = `fd-row fd-frame${frame.in_app === false ? " fd-frame-library" : ""}`;
  const head = (
    <>
      <strong>{frame.function ?? "(anonymous)"}</strong>
      <span className="fd-frame-location">{location(frame)}</span>
    </>
  );

  if (!hasSource && vars.length === 0) {
    return (
      <div className={className}>
        <div className="fd-frame-head">{head}</div>
      </div>
    );
  }
  return (
    <details className={className} open={defaultOpen}>
      <summary className="fd-frame-head">{head}</summary>
      {hasSource && <SourceContext frame={frame} />}
      {vars.length > 0 && (
        <div className="fd-vars">
          <div style={{ fontWeight: 600, marginBottom: 8 }}>Local variables</div>
          <dl className="fd-facts fd-mono">
            {vars.map(([name, value]) => (
              <div key={name} style={{ display: "contents" }}>
                <dt>{name}</dt>
                <dd>{formatValue(value)}</dd>
              </div>
            ))}
          </dl>
        </div>
      )}
    </details>
  );
}

// Sentry payloads list frames outermost first; the frame that threw is what a reader wants on top.
export function StackTrace({ frames }: { frames: StackFrame[] }) {
  const [showLibrary, setShowLibrary] = useState(false);
  const ordered = [...frames].reverse();
  const hasAppFrames = ordered.some((frame) => frame.in_app === true);
  // The throwing frame always stays visible, even inside a library.
  const isShown = (frame: StackFrame, index: number) =>
    showLibrary || !hasAppFrames || frame.in_app !== false || index === 0;
  const hiddenCount = ordered.filter((frame, i) => !isShown(frame, i)).length;
  const openIndex = Math.max(0, ordered.findIndex((frame) => frame.in_app === true));

  return (
    <>
      {frames.some((frame) =>
        frame.resolved === false && frame.in_app !== false && frame.context_line === undefined
      ) && (
        <p className="fd-muted" style={{ marginTop: 0 }}>
          Some frames point at minified code. Upload source maps for this release to see the
          original files.
        </p>
      )}
      <div className="fd-card" style={{ overflow: "hidden" }}>
        {ordered.map((frame, i) =>
          isShown(frame, i) && <Frame key={i} frame={frame} defaultOpen={i === openIndex} />
        )}
      </div>
      {(hiddenCount > 0 || showLibrary) && (
        <Button
          style={{ marginTop: 12 }}
          onClick={() => setShowLibrary(!showLibrary)}
        >
          {showLibrary
            ? "Hide library frames"
            : `Show ${hiddenCount} library ${hiddenCount === 1 ? "frame" : "frames"}`}
        </Button>
      )}
    </>
  );
}
