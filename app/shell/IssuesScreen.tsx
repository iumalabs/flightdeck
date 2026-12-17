import { useState } from "react";
import { useApi, withProject } from "../lib/use-api.ts";
import { useStoredState } from "../lib/use-stored-state.ts";
import { Link } from "../lib/navigation.tsx";
import { plural } from "../lib/format.ts";
import { Button, Empty, LoadError, Loading, PageHeader, Segmented } from "../ui/ui.tsx";
import { IssueList } from "./IssueRow.tsx";
import type { Issue } from "./IssueRow.tsx";
import { pathFor } from "./paths.ts";

type StatusFilter = "unresolved" | "resolved" | "all";
type SortOrder = "recent" | "events" | "new";

const STATUS_FILTERS: { value: StatusFilter; label: string }[] = [
  { value: "unresolved", label: "Unresolved" },
  { value: "resolved", label: "Resolved" },
  { value: "all", label: "All" },
];

const SORTERS: Record<SortOrder, (a: Issue, b: Issue) => number> = {
  recent: (a, b) => b.lastSeen.localeCompare(a.lastSeen),
  events: (a, b) => b.eventCount - a.eventCount,
  new: (a, b) => b.firstSeen.localeCompare(a.firstSeen),
};

const ALL_ENVIRONMENTS = "";
const PAGE_SIZE = 50;

export function IssuesScreen({ projectId }: { projectId: string | null }) {
  // Filters are kept for the tab's lifetime so that opening an issue and coming back does not
  // reset them.
  const [status, setStatus] = useStoredState<StatusFilter>(
    "flightdeck.issues.status",
    "unresolved",
  );
  const [sort, setSort] = useStoredState<SortOrder>("flightdeck.issues.sort", "recent");
  const [search, setSearch] = useStoredState<string>("flightdeck.issues.search", "");
  const [environment, setEnvironment] = useState(ALL_ENVIRONMENTS);
  const [limit, setLimit] = useState(PAGE_SIZE);

  // The API knows "unresolved" and "all"; "resolved" is narrowed here.
  const request = useApi<{ issues: Issue[] }>(
    withProject(status === "unresolved" ? "/issues" : "/issues?status=all", projectId),
  );
  const issues = request.data?.issues ?? [];

  const environments = [...new Set(issues.map((issue) => issue.environment))]
    .filter((env): env is string => env !== null).sort();
  // A choice that the current project or status does not offer must not silently hide everything.
  const activeEnvironment = environments.includes(environment) ? environment : ALL_ENVIRONMENTS;
  const query = search.trim().toLowerCase();

  const visible = issues
    .filter((issue) => status !== "resolved" || issue.status === "resolved")
    .filter((issue) => !activeEnvironment || issue.environment === activeEnvironment)
    .filter((issue) =>
      !query || issue.title.toLowerCase().includes(query) ||
      (issue.culprit ?? "").toLowerCase().includes(query)
    )
    .sort(SORTERS[sort] ?? SORTERS.recent);

  const renderList = () => {
    if (request.loading) return <Loading rows={6} />;
    if (request.error) {
      return <LoadError what="issues" error={request.error} onRetry={request.reload} />;
    }
    if (visible.length > 0) {
      return (
        <>
          <IssueList issues={visible.slice(0, limit)} />
          {visible.length > limit && (
            <div style={{ marginTop: 16, textAlign: "center" }}>
              <Button onClick={() => setLimit(limit + PAGE_SIZE)}>
                Show more ({visible.length - limit} left)
              </Button>
            </div>
          )}
        </>
      );
    }
    if (query || activeEnvironment) {
      return (
        <Empty
          title="No matching issues"
          body="Nothing matches the search and filters you have set."
          action={
            <Button
              onClick={() => {
                setSearch("");
                setEnvironment(ALL_ENVIRONMENTS);
              }}
            >
              Clear search and filters
            </Button>
          }
        />
      );
    }
    if (status === "resolved") {
      return <Empty title="No resolved issues" body="Issues you resolve are listed here." />;
    }
    return (
      <Empty
        title="No issues yet"
        body="Errors from your app appear here, grouped, with full stack traces."
        action={<Link href={pathFor("setup")}>Install an SDK</Link>}
      />
    );
  };

  return (
    <div>
      <PageHeader
        title="Issues"
        subtitle={request.data ? plural(visible.length, "issue") : undefined}
        actions={
          <Segmented label="Status" options={STATUS_FILTERS} value={status} onChange={setStatus} />
        }
      />
      <div className="fd-toolbar">
        <input
          type="search"
          className="fd-input"
          aria-label="Search issues"
          placeholder="Search by title or location"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />
        {environments.length > 0 && (
          <select
            className="fd-select"
            aria-label="Environment"
            value={activeEnvironment}
            onChange={(event) => setEnvironment(event.target.value)}
          >
            <option value={ALL_ENVIRONMENTS}>All environments</option>
            {environments.map((env) => <option key={env} value={env}>{env}</option>)}
          </select>
        )}
        <select
          className="fd-select"
          aria-label="Sort by"
          value={sort}
          onChange={(event) => setSort(event.target.value as SortOrder)}
        >
          <option value="recent">Last seen</option>
          <option value="events">Most events</option>
          <option value="new">Newest</option>
        </select>
      </div>
      {renderList()}
    </div>
  );
}
