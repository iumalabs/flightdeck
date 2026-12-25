import { useEffect, useState } from "react";
import { useApi, withProject } from "../lib/use-api.ts";
import { useAction } from "../lib/use-action.ts";
import { useStoredState } from "../lib/use-stored-state.ts";
import { Link } from "../lib/navigation.tsx";
import { formatCount, plural } from "../lib/format.ts";
import {
  ActionNotice,
  Button,
  Empty,
  LoadError,
  Loading,
  PageHeader,
  Segmented,
} from "../ui/ui.tsx";
import { IssueList } from "./IssueRow.tsx";
import type { Issue } from "./IssueRow.tsx";
import { pathFor } from "./paths.ts";

type Status = "unresolved" | "resolved" | "ignored";
type StatusFilter = Status | "all";
type SortOrder = "recent" | "events" | "new";

const STATUS_FILTERS: { value: StatusFilter; label: string }[] = [
  { value: "unresolved", label: "Unresolved" },
  { value: "resolved", label: "Resolved" },
  { value: "ignored", label: "Ignored" },
  { value: "all", label: "All" },
];

const ALL_ENVIRONMENTS = "";
const PAGE_SIZE = 50;
// The most the API returns in one list, and changes in one request.
const MAX_LISTED = 500;
const MAX_SELECTED = 100;
const REFRESH_MS = 60_000;
const SEARCH_DELAY_MS = 300;

const STATUS_ACTIONS: { status: Status; label: string; done: string }[] = [
  { status: "resolved", label: "Resolve", done: "resolved" },
  { status: "ignored", label: "Ignore", done: "ignored" },
  { status: "unresolved", label: "Reopen", done: "reopened" },
];

interface IssuePage {
  issues: Issue[];
  total: number;
  environments: string[];
}

function useDelayed(value: string, ms: number): string {
  const [delayed, setDelayed] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDelayed(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return delayed;
}

export function IssuesScreen({ projectId }: { projectId: string | null }) {
  // Filters are kept for the tab's lifetime so that opening an issue and coming back does not
  // reset them.
  const [status, setStatus] = useStoredState<StatusFilter>(
    "flightdeck.issues.status",
    "unresolved",
  );
  const [sort, setSort] = useStoredState<SortOrder>("flightdeck.issues.sort", "recent");
  const [search, setSearch] = useStoredState<string>("flightdeck.issues.search", "");
  // Another project has other environments, so the choice only holds for the one it was made in.
  const [environmentChoice, setEnvironmentChoice] = useState({ projectId, name: ALL_ENVIRONMENTS });
  const environment = environmentChoice.projectId === projectId
    ? environmentChoice.name
    : ALL_ENVIRONMENTS;
  const setEnvironment = (name: string) => setEnvironmentChoice({ projectId, name });
  const [limit, setLimit] = useState(PAGE_SIZE);
  const [selection, setSelection] = useState<ReadonlySet<string>>(new Set());
  const { busy, notice, setNotice, run } = useAction();

  const query = useDelayed(search.trim(), SEARCH_DELAY_MS);
  const params = new URLSearchParams({ status, sort, limit: String(limit) });
  if (query) params.set("q", query);
  if (environment) params.set("environment", environment);
  const request = useApi<IssuePage>(withProject(`/issues?${params}`, projectId), {
    refreshMs: REFRESH_MS,
    keepWithin: `${projectId} ${status}`,
  });
  const issues = request.data?.issues ?? [];
  const total = request.data?.total ?? 0;
  const environments = [
    ...new Set([...(request.data?.environments ?? []), ...(environment ? [environment] : [])]),
  ].sort();

  // Only what is on screen can be changed: a selected issue that a filter hides is not included.
  const selected = issues.filter((issue) => selection.has(issue.id)).slice(0, MAX_SELECTED);
  const selectable = issues.slice(0, MAX_SELECTED);
  const allSelected = selected.length > 0 && selected.length === selectable.length;

  const toggle = (id: string) => {
    setNotice(null);
    const next = new Set(selected.map((issue) => issue.id));
    if (!next.delete(id)) next.add(id);
    setSelection(next);
  };
  const changeStatus = async ({ status, done }: typeof STATUS_ACTIONS[number]) => {
    const res = await run(
      {
        method: "POST",
        path: withProject("/issues/status", projectId),
        body: { ids: selected.map((issue) => issue.id), status },
      },
      {
        success: `${plural(selected.length, "issue")} ${done}.`,
        failure: "Couldn't update these issues. Try again.",
      },
    );
    if (!res) return;
    setSelection(new Set());
    request.reload();
  };

  const renderList = () => {
    if (request.loading) return <Loading rows={6} />;
    if (request.error) {
      return <LoadError what="issues" error={request.error} onRetry={request.reload} />;
    }
    if (issues.length > 0) {
      return (
        <>
          <div className="fd-bulk">
            <label className="fd-check">
              <input
                type="checkbox"
                ref={(box) => {
                  if (box) box.indeterminate = selected.length > 0 && !allSelected;
                }}
                checked={allSelected}
                onChange={() => {
                  setNotice(null);
                  setSelection(new Set(allSelected ? [] : selectable.map((issue) => issue.id)));
                }}
              />
              <span>
                {selected.length > 0 ? `${formatCount(selected.length)} selected` : "Select all"}
              </span>
            </label>
            {selected.length > 0 && STATUS_ACTIONS
              .filter((action) => selected.some((issue) => issue.status !== action.status))
              .map((action) => (
                <Button
                  key={action.status}
                  disabled={busy}
                  onClick={() => changeStatus(action)}
                >
                  {action.label}
                </Button>
              ))}
          </div>
          <IssueList
            issues={issues}
            selection={{ selected: new Set(selected.map((issue) => issue.id)), onToggle: toggle }}
          />
          {total > issues.length && (
            <div style={{ marginTop: 16, textAlign: "center" }}>
              {issues.length < MAX_LISTED
                ? (
                  <Button onClick={() => setLimit(Math.min(limit + PAGE_SIZE, MAX_LISTED))}>
                    Show more ({formatCount(total - issues.length)} left)
                  </Button>
                )
                : (
                  <p className="fd-muted">
                    The first {formatCount(MAX_LISTED)} issues are shown. Search to find the others.
                  </p>
                )}
            </div>
          )}
        </>
      );
    }
    if (query || environment) {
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
    if (status === "ignored") {
      return (
        <Empty
          title="No ignored issues"
          body="Ignore an issue you do not plan to fix. It leaves the unresolved list and sends no alerts."
        />
      );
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
        subtitle={request.data ? plural(total, "issue") : undefined}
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
            value={environment}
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
      <ActionNotice notice={notice} />
      {renderList()}
    </div>
  );
}
