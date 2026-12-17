import type { ReactNode } from "react";
import type { ApiState } from "../lib/use-api.ts";
import { Link } from "../lib/navigation.tsx";
import { Empty, LoadError, Loading } from "../ui/ui.tsx";
import { pathFor } from "./paths.ts";
import type { Screen } from "./paths.ts";

// The frame every detail page shares: the way back, and the loading, not-found and error states.
export function DetailPage<T>(
  { screen, back, what, request, children }: {
    screen: Screen;
    /** Name of the list this page belongs to. */
    back: string;
    /** The item in lower case, e.g. "release". */
    what: string;
    request: ApiState<T>;
    children: (data: T) => ReactNode;
  },
) {
  const { data, loading, error, reload } = request;
  return (
    <div>
      <Link href={pathFor(screen)} className="fd-back">← Back to {back}</Link>
      {data ? children(data) : loading ? <Loading /> : error?.status === 404
        ? (
          <Empty
            title={`${what[0].toUpperCase()}${what.slice(1)} not found`}
            body="It may belong to another project. Switch projects in the menu and open it again."
          />
        )
        : error && <LoadError what={`this ${what}`} error={error} onRetry={reload} />}
    </div>
  );
}
