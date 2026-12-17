import { useEffect, useRef, useState } from "react";
import { useApi, withProject } from "../lib/use-api.ts";
import { useStoredState } from "../lib/use-stored-state.ts";
import { Badge, Button, Empty, LoadError, Loading, PageHeader, Segmented } from "../ui/ui.tsx";
import { LogList } from "./LogLine.tsx";
import type { LogRecord } from "./LogLine.tsx";

const LEVELS = ["trace", "debug", "info", "warn", "error", "fatal"];
const MAX_LIVE_LINES = 500;
const MAX_RETRY_DELAY_MS = 30_000;

type View = "live" | "search";
type OnViewTrace = (traceId: string) => Promise<boolean>;

interface TailLine {
  id: number;
  line: LogRecord;
}

function LevelSelect({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  return (
    <select
      className="fd-select"
      aria-label="Level"
      value={value}
      onChange={(event) => onChange(event.target.value)}
    >
      <option value="">All levels</option>
      {LEVELS.map((level) => <option key={level} value={level}>{level}</option>)}
    </select>
  );
}

// The newest lines sent while this screen is open. Reconnects by itself, waiting longer each time.
function useLiveTail(projectId: string | null) {
  const [lines, setLines] = useState<TailLine[]>([]);
  const [connected, setConnected] = useState(false);
  const nextId = useRef(0);

  useEffect(() => {
    let socket: WebSocket;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let delay = 1000;
    let stopped = false;

    const connect = () => {
      const scheme = location.protocol === "https:" ? "wss:" : "ws:";
      const path = withProject("/api/internal/v1/logs/live-tail", projectId);
      socket = new WebSocket(`${scheme}//${location.host}${path}`);
      socket.onopen = () => {
        delay = 1000;
        setConnected(true);
      };
      socket.onmessage = (event) => {
        try {
          const { records } = JSON.parse(event.data) as { records: LogRecord[] };
          const added = records.map((line) => ({ id: nextId.current++, line }));
          setLines((previous) => [...added, ...previous].slice(0, MAX_LIVE_LINES));
        } catch {
          // A malformed frame must not end the tail.
        }
      };
      socket.onclose = () => {
        if (stopped) return;
        setConnected(false);
        timer = setTimeout(connect, delay);
        delay = Math.min(delay * 2, MAX_RETRY_DELAY_MS);
      };
    };

    setLines([]);
    connect();
    return () => {
      stopped = true;
      clearTimeout(timer);
      socket.close();
    };
  }, [projectId]);

  return { lines, connected };
}

function LiveTail(
  { projectId, onViewTrace }: { projectId: string | null; onViewTrace: OnViewTrace },
) {
  const { lines, connected } = useLiveTail(projectId);
  const [level, setLevel] = useState("");
  // Lines keep arriving while paused; only the view stands still.
  const [paused, setPaused] = useState<TailLine[] | null>(null);
  const shown = (paused ?? lines).filter(({ line }) => !level || line.level === level);

  return (
    <>
      <div className="fd-toolbar" style={{ alignItems: "center" }}>
        <LevelSelect value={level} onChange={setLevel} />
        <Button onClick={() => setPaused(paused ? null : lines)}>
          {paused ? "Resume" : "Pause"}
        </Button>
        <span role="status">
          {paused
            ? <Badge tone="warning" dot>Paused</Badge>
            : connected
            ? <Badge tone="success" dot>Connected</Badge>
            : <Badge tone="warning" dot>Connecting…</Badge>}
        </span>
      </div>
      {shown.length > 0
        ? (
          <LogList
            lines={shown.map(({ line }) => line)}
            keys={shown.map(({ id }) => id)}
            onViewTrace={onViewTrace}
          />
        )
        : (
          <Empty
            title="Waiting for log lines…"
            body="New lines appear here as your app sends them. Earlier ones are in search."
          />
        )}
    </>
  );
}

interface LogPage {
  lines: LogRecord[];
  nextCursor: string | null;
}

function LogResults({ path, onViewTrace }: { path: string; onViewTrace: OnViewTrace }) {
  const first = useApi<LogPage>(path);
  const [more, setMore] = useState<LogRecord[]>([]);
  const [cursor, setCursor] = useState<string | null | undefined>(undefined);
  const next = useApi<LogPage>(
    cursor ? `${path}${path.includes("?") ? "&" : "?"}cursor=${cursor}` : null,
  );

  if (first.loading) return <Loading rows={6} />;
  if (!first.data) {
    return first.error && <LoadError what="logs" error={first.error} onRetry={first.reload} />;
  }
  if (first.data.lines.length === 0) {
    return <Empty title="No matching log lines" body="Try other words, or a different level." />;
  }

  const loaded = [...first.data.lines, ...more, ...(next.data?.lines ?? [])];
  const following = next.data ? next.data.nextCursor : cursor ? cursor : first.data.nextCursor;
  return (
    <>
      <LogList lines={loaded} onViewTrace={onViewTrace} />
      {next.error && <LoadError what="more lines" error={next.error} onRetry={next.reload} />}
      {following && !next.error && (
        <div style={{ marginTop: 16, textAlign: "center" }}>
          <Button
            disabled={next.loading}
            onClick={() => {
              setMore([...more, ...(next.data?.lines ?? [])]);
              setCursor(following);
            }}
          >
            {next.loading ? "Loading…" : "Show older lines"}
          </Button>
        </div>
      )}
    </>
  );
}

function Search(
  { projectId, onViewTrace }: { projectId: string | null; onViewTrace: OnViewTrace },
) {
  const [text, setText] = useState("");
  const [level, setLevel] = useState("");
  const [submitted, setSubmitted] = useState({ text: "", attempt: 0 });

  const params = new URLSearchParams();
  if (submitted.text) params.set("q", submitted.text);
  if (level) params.set("level", level);
  const query = params.toString();
  const path = withProject(`/logs/search${query ? `?${query}` : ""}`, projectId);

  return (
    <>
      <form
        role="search"
        className="fd-toolbar"
        onSubmit={(event) => {
          event.preventDefault();
          // Searching again for the same words looks for lines that arrived since.
          setSubmitted({ text: text.trim(), attempt: submitted.attempt + 1 });
        }}
      >
        <input
          type="search"
          className="fd-input"
          aria-label="Search log content"
          placeholder="Search log content…"
          value={text}
          onChange={(event) => setText(event.target.value)}
        />
        <LevelSelect value={level} onChange={setLevel} />
        <Button type="submit" variant="primary">Search</Button>
      </form>
      <LogResults key={`${path} ${submitted.attempt}`} path={path} onViewTrace={onViewTrace} />
    </>
  );
}

export function LogsScreen(
  { projectId, onViewTrace }: { projectId: string | null; onViewTrace: OnViewTrace },
) {
  const [view, setView] = useStoredState<View>("flightdeck.logs.view", "live");
  return (
    <div>
      <PageHeader
        title="Logs"
        actions={
          <Segmented
            label="View"
            options={[{ value: "live", label: "Live tail" }, { value: "search", label: "Search" }]}
            value={view}
            onChange={setView}
          />
        }
      />
      {view === "search"
        ? <Search projectId={projectId} onViewTrace={onViewTrace} />
        : <LiveTail projectId={projectId} onViewTrace={onViewTrace} />}
    </div>
  );
}
