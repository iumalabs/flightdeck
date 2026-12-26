import { useApi, withProject } from "../lib/use-api.ts";
import { Link } from "../lib/navigation.tsx";
import { formatPercent } from "../lib/format.ts";
import { PageHeader, Section, TimeAgo } from "../ui/ui.tsx";
import { DetailPage } from "./DetailPage.tsx";
import { ReleaseName } from "./ReleaseName.tsx";
import { pathFor } from "./paths.ts";

interface ReleaseDetail {
  id: string;
  version: string;
  firstSeen: string;
  dateReleased: string | null;
  repositoryUrl: string | null;
  environments: {
    environment: string;
    adoptionPercent: number;
    crashFreeSessionRate: number | null;
    crashFreeUserRate: number | null;
  }[];
  commits: { sha: string; message: string | null; author: string | null }[];
  deploys: { environment: string; deployedAt: string }[];
  regressedIssues: { issueId: string; title: string }[];
}

export function ReleaseDetailScreen(
  { releaseId, projectId }: { releaseId: string; projectId: string | null },
) {
  const request = useApi<ReleaseDetail>(
    withProject(`/releases/${encodeURIComponent(releaseId)}`, projectId),
  );
  return (
    <DetailPage screen="releases" back="Releases" what="release" request={request}>
      {(release) => <ReleaseBody release={release} />}
    </DetailPage>
  );
}

function ReleaseBody({ release }: { release: ReleaseDetail }) {
  return (
    <>
      <PageHeader
        title={<ReleaseName version={release.version} repositoryUrl={release.repositoryUrl} />}
        subtitle={release.dateReleased
          ? (
            <>
              Released <TimeAgo value={release.dateReleased} />
            </>
          )
          : (
            <>
              First seen <TimeAgo value={release.firstSeen} />, not finalized
            </>
          )}
      />

      {release.regressedIssues.length > 0 && (
        <Section title="Regressed in this release">
          <ul className="fd-card fd-list">
            {release.regressedIssues.map((issue) => (
              <li key={issue.issueId} className="fd-row">
                <Link
                  href={pathFor("issues", issue.issueId)}
                  className="fd-list-link"
                  style={{ fontWeight: 600, overflowWrap: "anywhere" }}
                >
                  {issue.title}
                </Link>
              </li>
            ))}
          </ul>
        </Section>
      )}

      <Section title="Health by environment">
        {release.environments.length === 0
          ? (
            <p className="fd-muted">
              No session data yet. It comes from SDKs with session tracking on.
            </p>
          )
          : (
            <div className="fd-card fd-table-card">
              <table className="fd-table">
                <thead>
                  <tr>
                    <th scope="col">Environment</th>
                    <th scope="col" className="fd-num">Adoption</th>
                    <th scope="col" className="fd-num">Crash-free sessions</th>
                    <th scope="col" className="fd-num">Crash-free users</th>
                  </tr>
                </thead>
                <tbody>
                  {release.environments.map((env) => (
                    <tr key={env.environment}>
                      <td>{env.environment}</td>
                      <td className="fd-num" data-label="Adoption">
                        {formatPercent(env.adoptionPercent)}
                      </td>
                      <td className="fd-num" data-label="Crash-free sessions">
                        {formatPercent(env.crashFreeSessionRate)}
                      </td>
                      <td className="fd-num" data-label="Crash-free users">
                        {formatPercent(env.crashFreeUserRate)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
      </Section>

      {release.commits.length > 0 && (
        <Section title="Commits">
          <ul className="fd-card fd-list">
            {release.commits.map((commit) => (
              <li key={commit.sha} className="fd-row fd-list-item">
                <div style={{ overflowWrap: "anywhere" }}>{commit.message ?? "No message"}</div>
                <div className="fd-muted">
                  <span className="fd-mono">{commit.sha.slice(0, 7)}</span>
                  {commit.author && ` by ${commit.author}`}
                </div>
              </li>
            ))}
          </ul>
        </Section>
      )}

      {release.deploys.length > 0 && (
        <Section title="Deploys">
          <ul className="fd-card fd-list">
            {release.deploys.map((deploy, i) => (
              <li key={i} className="fd-row fd-list-item">
                {deploy.environment}{" "}
                <span className="fd-muted">
                  <TimeAgo value={deploy.deployedAt} />
                </span>
              </li>
            ))}
          </ul>
        </Section>
      )}
    </>
  );
}
