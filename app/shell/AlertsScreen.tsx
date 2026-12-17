import { useApi, withProject } from "../lib/use-api.ts";
import { Link } from "../lib/navigation.tsx";
import { Empty, LoadError, Loading, PageHeader } from "../ui/ui.tsx";
import { IncidentStatus, IncidentTime } from "./CheckDetailScreen.tsx";
import type { Incident } from "./CheckDetailScreen.tsx";
import { pathFor } from "./paths.ts";

type CheckIncident = Incident & { checkId: string; checkName: string };

export function AlertsScreen({ projectId }: { projectId: string | null }) {
  const request = useApi<{ incidents: CheckIncident[] }>(withProject("/incidents", projectId));
  const incidents = request.data?.incidents ?? [];

  const renderList = () => {
    if (request.loading) return <Loading rows={4} />;
    if (request.error) {
      return <LoadError what="incidents" error={request.error} onRetry={request.reload} />;
    }
    if (incidents.length === 0) {
      return (
        <Empty
          title="No incidents yet"
          body="An incident opens when an uptime check keeps failing, and resolves by itself when it recovers."
          action={<Link href={pathFor("uptime")}>See uptime checks</Link>}
        />
      );
    }
    return (
      <ul className="fd-card fd-list">
        {incidents.map((incident) => (
          <li key={incident.id} className="fd-row">
            <Link href={pathFor("uptime", incident.checkId)} className="fd-list-link">
              <div style={{ fontWeight: 600, overflowWrap: "anywhere" }}>{incident.checkName}</div>
              <div className="fd-issue-meta">
                <IncidentStatus incident={incident} />
                <span>
                  <IncidentTime incident={incident} />
                </span>
              </div>
            </Link>
          </li>
        ))}
      </ul>
    );
  };

  return (
    <div>
      <PageHeader title="Alerts" subtitle="Incidents found by your uptime checks" />
      {renderList()}
    </div>
  );
}
