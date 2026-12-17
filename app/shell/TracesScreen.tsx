import { useState } from "react";
import { useApi, withProject } from "../lib/use-api.ts";
import { useStoredState } from "../lib/use-stored-state.ts";
import { Link } from "../lib/navigation.tsx";
import { formatCount, formatDuration, plural } from "../lib/format.ts";
import { Button, Empty, LoadError, Loading, PageHeader } from "../ui/ui.tsx";
import { pathFor } from "./paths.ts";

interface Operation {
  name: string;
  op: string | null;
  p50Ms: number;
  p95Ms: number;
  count: number;
  latestTransactionId: string;
}

type SortField = "name" | "p50Ms" | "p95Ms" | "count";
type SortDirection = "ascending" | "descending";

// Numbers start with the slowest or busiest operation, names with A.
const COLUMNS: { field: SortField; label: string; first: SortDirection }[] = [
  { field: "name", label: "Operation", first: "ascending" },
  { field: "p50Ms", label: "p50", first: "descending" },
  { field: "p95Ms", label: "p95", first: "descending" },
  { field: "count", label: "Count", first: "descending" },
];

export function TracesScreen({ projectId }: { projectId: string | null }) {
  const request = useApi<{ operations: Operation[] }>(withProject("/traces", projectId));
  const [search, setSearch] = useStoredState<string>("flightdeck.traces.search", "");
  const [field, setField] = useState<SortField>("p95Ms");
  const [direction, setDirection] = useState<SortDirection>("descending");

  const operations = request.data?.operations ?? [];
  const query = search.trim().toLowerCase();
  const visible = operations
    .filter((item) => !query || `${item.name} ${item.op ?? ""}`.toLowerCase().includes(query))
    .sort((a, b) => {
      const order = field === "name" ? a.name.localeCompare(b.name) : a[field] - b[field];
      return direction === "ascending" ? order : -order;
    });

  const sortBy = (column: typeof COLUMNS[number]) => {
    if (column.field === field) {
      setDirection(direction === "ascending" ? "descending" : "ascending");
    } else {
      setField(column.field);
      setDirection(column.first);
    }
  };

  const renderList = () => {
    if (request.loading) return <Loading rows={6} />;
    if (request.error) {
      return <LoadError what="traces" error={request.error} onRetry={request.reload} />;
    }
    if (operations.length === 0) {
      return (
        <Empty
          title="No traces yet"
          body="Turn on tracing in your SDK to see how long requests and page loads take, span by span."
          action={<Link href={pathFor("setup")}>Set up an SDK</Link>}
        />
      );
    }
    if (visible.length === 0) {
      return (
        <Empty
          title="No matching operations"
          body="Nothing matches your search."
          action={<Button onClick={() => setSearch("")}>Clear search</Button>}
        />
      );
    }
    return (
      <div className="fd-card fd-table-card fd-table-sortable">
        <table className="fd-table">
          <thead>
            <tr>
              {COLUMNS.map((column) => (
                <th
                  key={column.field}
                  scope="col"
                  className={column.field === "name" ? undefined : "fd-num"}
                  aria-sort={column.field === field ? direction : undefined}
                >
                  <button type="button" className="fd-sort" onClick={() => sortBy(column)}>
                    {column.label}
                    <span aria-hidden="true">
                      {column.field !== field ? "" : direction === "ascending" ? " ↑" : " ↓"}
                    </span>
                  </button>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {visible.map((item) => (
              <tr key={item.name}>
                <td>
                  <Link
                    href={pathFor("traces", item.latestTransactionId)}
                    className="fd-row-link"
                  >
                    {item.name}
                  </Link>
                  {item.op && <div className="fd-muted">{item.op}</div>}
                </td>
                <td className="fd-num" data-label="p50">{formatDuration(item.p50Ms)}</td>
                <td className="fd-num" data-label="p95">{formatDuration(item.p95Ms)}</td>
                <td className="fd-num" data-label="Count">{formatCount(item.count)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  };

  return (
    <div>
      <PageHeader
        title="Traces"
        subtitle={operations.length > 0
          ? `${plural(visible.length, "operation")}. Each opens its latest trace.`
          : undefined}
      />
      {operations.length > 0 && (
        <div className="fd-toolbar">
          <input
            type="search"
            className="fd-input"
            aria-label="Search operations"
            placeholder="Search by name"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
        </div>
      )}
      {renderList()}
    </div>
  );
}
