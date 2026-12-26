import { commitHash } from "../../worker/modules/releases/commit-name.ts";

/** A release as people should read it: its version, or "commit 75363e8" when it is only a hash. */
export function ReleaseName(
  { version, repositoryUrl }: { version: string; repositoryUrl?: string | null },
) {
  const hash = commitHash(version);
  if (!hash) return <>{version}</>;
  const short = <span className="fd-mono">{hash.slice(0, 7)}</span>;
  return (
    <span title={version}>
      <span className="fd-release-kind">commit</span> {repositoryUrl
        ? (
          <a href={`${repositoryUrl}/commit/${hash}`} target="_blank" rel="noreferrer">
            {short}
          </a>
        )
        : short}
    </span>
  );
}
