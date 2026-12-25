import { useState } from "react";
import { useApi } from "../lib/use-api.ts";
import type { ApiFailure } from "../lib/use-api.ts";
import { Button, Empty, LoadError, Loading, PageHeader, TimeAgo } from "../ui/ui.tsx";
import { describeAction, describeDetails } from "./activity.ts";
import type { ActivityEntry } from "./activity.ts";

interface Page {
  entries: ActivityEntry[];
  next: number | null;
}

export function ActivityScreen() {
  const first = useApi<Page>("/audit-log");
  const [older, setOlder] = useState<Page[]>([]);
  const [busy, setBusy] = useState(false);
  const [olderError, setOlderError] = useState<ApiFailure | null>(null);

  const pages = first.data ? [first.data, ...older] : [];
  const entries = pages.flatMap((page) => page.entries);
  const next = pages.at(-1)?.next ?? null;

  const loadOlder = async () => {
    setBusy(true);
    setOlderError(null);
    try {
      const res = await fetch(`/api/internal/v1/audit-log?before=${next}`, {
        credentials: "same-origin",
      });
      if (res.ok) {
        const page = await res.json() as Page;
        setOlder((prev) => [...prev, page]);
      } else setOlderError({ status: res.status });
    } catch {
      setOlderError({ status: null });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      <PageHeader title="Activity" subtitle="Who changed what, across all projects" />
      {first.loading && <Loading rows={6} />}
      {first.error && <LoadError what="activity" error={first.error} onRetry={first.reload} />}
      {first.data && entries.length === 0 && (
        <Empty
          title="Nothing yet"
          body="Changes to projects, checks and issues will appear here."
        />
      )}
      {entries.length > 0 && (
        <ul className="fd-card fd-list" aria-label="Activity">
          {entries.map((entry) => (
            <li key={entry.id} className="fd-row fd-list-item">
              <div style={{ overflowWrap: "anywhere" }}>
                <strong>{entry.actor ?? "Unknown user"}</strong> {describeAction(entry.action)}
              </div>
              <div className="fd-issue-meta">
                <TimeAgo value={entry.createdAt} />
                {describeDetails(entry.details).map((detail) => (
                  <span key={detail} style={{ overflowWrap: "anywhere" }}>{detail}</span>
                ))}
              </div>
            </li>
          ))}
        </ul>
      )}
      {olderError && <LoadError what="older activity" error={olderError} onRetry={loadOlder} />}
      {next !== null && !olderError && (
        <div style={{ marginTop: 16 }}>
          <Button disabled={busy} onClick={loadOlder}>Load older</Button>
        </div>
      )}
    </div>
  );
}
