import { useEffect, useState } from "react";
import { EmptyState } from "../components/EmptyState.tsx";

interface Release {
  id: string;
  version: string;
  dateReleased: string | null;
  adoptionPercent: number | null;
  crashFreeSessionRate: number | null;
  crashFreeUserRate: number | null;
  deployCount: number;
}

function formatPercent(value: number | null): string {
  return value === null ? "—" : `${value.toFixed(1)}%`;
}

export interface ReleasesScreenProps {
  projectId: string | null;
  onSelectRelease: (id: string) => void;
}

export function ReleasesScreen({ projectId, onSelectRelease }: ReleasesScreenProps) {
  const [loading, setLoading] = useState(true);
  const [releases, setReleases] = useState<Release[] | null>(null);

  useEffect(() => {
    let cancelled = false;
    const params = projectId ? `?project=${projectId}` : "";
    fetch(`/api/internal/v1/releases${params}`, { credentials: "same-origin" })
      .then((res) => (res.ok ? res.json() as Promise<{ releases: Release[] }> : null))
      .then((data) => {
        if (!cancelled) setReleases(data?.releases ?? []);
      })
      .catch(() => {
        if (!cancelled) setReleases([]);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [projectId]);

  return (
    <div>
      <h1
        style={{
          fontFamily: "var(--font-display)",
          fontSize: 28,
          fontWeight: 600,
          margin: "0 0 20px",
        }}
      >
        Releases
      </h1>

      {loading
        ? null
        : releases && releases.length > 0
        ? (
          <div className="fd-card" style={{ overflowX: "auto" }}>
            <div style={{ minWidth: 640 }}>
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 12,
                  padding: "8px 16px",
                  borderBottom: "1px solid var(--line2)",
                  fontSize: 13,
                  color: "var(--fg3)",
                  textTransform: "uppercase",
                  letterSpacing: ".08em",
                }}
              >
                <span style={{ flex: 1 }}>Version</span>
                <span style={{ width: 90, textAlign: "right" }}>Adoption</span>
                <span style={{ width: 110, textAlign: "right" }}>Crash-free sessions</span>
                <span style={{ width: 100, textAlign: "right" }}>Crash-free users</span>
                <span style={{ width: 70, textAlign: "right" }}>Deploys</span>
              </div>
              {releases.map((release) => (
                <div
                  key={release.id}
                  onClick={() => onSelectRelease(release.id)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      onSelectRelease(release.id);
                    }
                  }}
                  role="button"
                  tabIndex={0}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 12,
                    padding: "12px 16px",
                    borderBottom: "1px solid var(--line2)",
                    cursor: "pointer",
                  }}
                >
                  <span
                    style={{ flex: 1, minWidth: 0, fontFamily: "var(--font-mono)", fontSize: 15 }}
                  >
                    {release.version}
                    {!release.dateReleased && (
                      <span style={{ color: "var(--fg3)", fontSize: 13, marginLeft: 8 }}>
                        unfinalized
                      </span>
                    )}
                  </span>
                  <span style={{ width: 90, textAlign: "right", fontSize: 14 }}>
                    {formatPercent(release.adoptionPercent)}
                  </span>
                  <span style={{ width: 110, textAlign: "right", fontSize: 14 }}>
                    {formatPercent(release.crashFreeSessionRate)}
                  </span>
                  <span style={{ width: 100, textAlign: "right", fontSize: 14 }}>
                    {formatPercent(release.crashFreeUserRate)}
                  </span>
                  <span
                    style={{ width: 70, textAlign: "right", fontSize: 14, color: "var(--fg3)" }}
                  >
                    {release.deployCount}
                  </span>
                </div>
              ))}
            </div>
          </div>
        )
        : (
          <EmptyState
            title="No releases yet"
            body="Tell FlightDeck about a deploy and adoption, crash-free rate and regressions will show up here."
          />
        )}
    </div>
  );
}
