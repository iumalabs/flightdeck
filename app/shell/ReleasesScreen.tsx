import { useApi, withProject } from "../lib/use-api.ts";
import { Link } from "../lib/navigation.tsx";
import { formatCount, formatPercent, plural } from "../lib/format.ts";
import { Badge, Empty, LoadError, Loading, PageHeader, TimeAgo } from "../ui/ui.tsx";
import { ReleaseName } from "./ReleaseName.tsx";
import { pathFor } from "./paths.ts";

interface Release {
  id: string;
  version: string;
  firstSeen: string;
  dateReleased: string | null;
  adoptionPercent: number | null;
  crashFreeSessionRate: number | null;
  crashFreeUserRate: number | null;
  deployCount: number;
}

export function ReleasesScreen({ projectId }: { projectId: string | null }) {
  const request = useApi<{ releases: Release[] }>(withProject("/releases", projectId));
  const releases = request.data?.releases ?? [];

  const renderList = () => {
    if (request.loading) return <Loading rows={6} />;
    if (request.error) {
      return <LoadError what="releases" error={request.error} onRetry={request.reload} />;
    }
    if (releases.length === 0) {
      return (
        <Empty
          title="No releases yet"
          body="Create a release with sentry-cli, or turn on session tracking in your SDK, to compare versions by adoption and crash-free rate."
          action={<Link href={pathFor("settings", "integrations")}>Get a sentry-cli token</Link>}
        />
      );
    }
    return (
      <div className="fd-card fd-table-card">
        <table className="fd-table">
          <thead>
            <tr>
              <th scope="col">Version</th>
              <th scope="col" className="fd-num">Adoption</th>
              <th scope="col" className="fd-num">Crash-free sessions</th>
              <th scope="col" className="fd-num">Crash-free users</th>
              <th scope="col" className="fd-num">Deploys</th>
            </tr>
          </thead>
          <tbody>
            {releases.map((release) => (
              <tr key={release.id}>
                <td>
                  <Link href={pathFor("releases", release.id)} className="fd-row-link fd-mono">
                    <ReleaseName version={release.version} />
                  </Link>
                  <div className="fd-muted">
                    {release.dateReleased
                      ? (
                        <>
                          Released <TimeAgo value={release.dateReleased} />
                        </>
                      )
                      : (
                        <>
                          First seen <TimeAgo value={release.firstSeen} />{" "}
                          <Badge>Not finalized</Badge>
                        </>
                      )}
                  </div>
                </td>
                <td className="fd-num" data-label="Adoption">
                  {formatPercent(release.adoptionPercent)}
                </td>
                <td className="fd-num" data-label="Crash-free sessions">
                  {formatPercent(release.crashFreeSessionRate)}
                </td>
                <td className="fd-num" data-label="Crash-free users">
                  {formatPercent(release.crashFreeUserRate)}
                </td>
                <td className="fd-num" data-label="Deploys">{formatCount(release.deployCount)}</td>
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
        title="Releases"
        subtitle={releases.length > 0 ? plural(releases.length, "release") : undefined}
      />
      {renderList()}
    </div>
  );
}
