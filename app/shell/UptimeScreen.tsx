import { useState } from "react";
import { useAction } from "../lib/use-action.ts";
import { useApi, withProject } from "../lib/use-api.ts";
import { Link } from "../lib/navigation.tsx";
import { formatPercent } from "../lib/format.ts";
import {
  ActionNotice,
  Badge,
  Button,
  Empty,
  Field,
  LoadError,
  Loading,
  PageHeader,
  Section,
} from "../ui/ui.tsx";
import type { Tone } from "../ui/ui.tsx";
import { pathFor } from "./paths.ts";

interface Check {
  id: string;
  name: string;
  type: string;
  target: string;
  status: string;
  uptimePercent: number | null;
}

const STATUS: Record<string, { tone: Tone; label: string }> = {
  up: { tone: "success", label: "Up" },
  down: { tone: "danger", label: "Down" },
};

export function CheckStatus({ status }: { status: string }) {
  const { tone, label } = STATUS[status] ?? { tone: "neutral", label: "Not checked yet" };
  return <Badge tone={tone} dot>{label}</Badge>;
}

export interface Checks<T> {
  checks: T[];
  /** An address seen in the project's own errors, only while it has no checks. */
  suggestedTarget: string | null;
}

// Nothing is monitored until this is pressed: the address comes from data anyone can send.
export function MonitorSuggestion(
  { projectId, target, onAdded }: {
    projectId: string | null;
    target: string;
    onAdded: () => void;
  },
) {
  const { busy, notice, run } = useAction();
  const add = async () => {
    const created = await run({
      method: "POST",
      path: withProject("/checks", projectId),
      body: { name: new URL(target).hostname, type: "http", target, intervalSeconds: 60 },
    }, { failure: "Couldn't add the check. Try again." });
    if (created) onAdded();
  };
  return (
    <div>
      <Button variant="primary" disabled={busy} onClick={add}>Monitor this address</Button>
      <ActionNotice notice={notice} />
    </div>
  );
}

function AddCheck(
  { projectId, onAdded, onCancel }: {
    projectId: string | null;
    onAdded: () => void;
    onCancel: () => void;
  },
) {
  const { busy, notice, run } = useAction();
  const [name, setName] = useState("");
  const [type, setType] = useState<"http" | "tcp">("http");
  const [target, setTarget] = useState("");

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    const created = await run({
      method: "POST",
      path: withProject("/checks", projectId),
      body: { name: name.trim(), type, target: target.trim(), intervalSeconds: 60 },
    }, {
      failure: (status, text) =>
        status === 400 && text
          ? text
          : status === 403
          ? "The check wasn't added. The project may have reached its limit of checks."
          : "Couldn't add the check. Try again.",
    });
    if (created) onAdded();
  };

  return (
    <Section title="New check">
      <form onSubmit={submit} className="fd-card fd-card-pad fd-form">
        <div className="fd-fields">
          <Field label="Name">
            <input
              className="fd-input"
              autoFocus
              required
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
          </Field>
          <Field label="Type">
            <select
              className="fd-select"
              value={type}
              onChange={(event) => setType(event.target.value as "http" | "tcp")}
            >
              <option value="http">HTTP</option>
              <option value="tcp">TCP</option>
            </select>
          </Field>
        </div>
        <Field label="Address" hint="Checked every minute. You can change that after adding it.">
          <input
            className="fd-input"
            required
            placeholder={type === "http" ? "https://example.com" : "host:port"}
            value={target}
            onChange={(event) => setTarget(event.target.value)}
          />
        </Field>
        <div>
          <div className="fd-actions">
            <Button type="submit" variant="primary" disabled={busy}>Add check</Button>
            <Button variant="quiet" onClick={onCancel}>Cancel</Button>
          </div>
          <ActionNotice notice={notice} />
        </div>
      </form>
    </Section>
  );
}

export function UptimeScreen({ projectId }: { projectId: string | null }) {
  const request = useApi<Checks<Check>>(withProject("/checks", projectId));
  const [adding, setAdding] = useState(false);
  const checks = request.data?.checks ?? [];
  const down = checks.filter((check) => check.status === "down").length;

  const renderList = () => {
    if (request.loading) return <Loading rows={4} />;
    if (request.error) {
      return <LoadError what="checks" error={request.error} onRetry={request.reload} />;
    }
    const suggested = request.data?.suggestedTarget;
    if (checks.length === 0 && suggested) {
      return !adding && (
        <Empty
          title="No uptime checks yet"
          body={
            <>
              Errors in this project come from{" "}
              <span className="fd-mono">{suggested}</span>. Check it every minute?
            </>
          }
          action={
            <MonitorSuggestion
              key={projectId}
              projectId={projectId}
              target={suggested}
              onAdded={request.reload}
            />
          }
        />
      );
    }
    if (checks.length === 0) {
      return !adding && (
        <Empty
          title="No uptime checks yet"
          body="FlightDeck can call a site or a port every minute and open an incident when it stops answering."
          action={
            <Button variant="primary" onClick={() => setAdding(true)}>Add the first check</Button>
          }
        />
      );
    }
    return (
      <div className="fd-card fd-table-card">
        <table className="fd-table">
          <thead>
            <tr>
              <th scope="col">Name</th>
              <th scope="col">Type</th>
              <th scope="col">Status</th>
              <th scope="col" className="fd-num">Uptime</th>
            </tr>
          </thead>
          <tbody>
            {checks.map((check) => (
              <tr key={check.id}>
                <td>
                  <Link href={pathFor("uptime", check.id)} className="fd-row-link">
                    {check.name}
                  </Link>
                  <div className="fd-muted fd-mono fd-truncate" title={check.target}>
                    {check.target}
                  </div>
                </td>
                <td>{check.type.toUpperCase()}</td>
                <td>
                  <CheckStatus status={check.status} />
                </td>
                <td className="fd-num" data-label="Uptime">{formatPercent(check.uptimePercent)}</td>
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
        title="Uptime"
        subtitle={checks.length === 0
          ? undefined
          : down > 0
          ? `${down} of ${checks.length} down`
          : "Nothing is down"}
        actions={!adding && <Button onClick={() => setAdding(true)}>Add a check</Button>}
      />
      {adding && (
        <AddCheck
          projectId={projectId}
          onAdded={() => {
            setAdding(false);
            request.reload();
          }}
          onCancel={() => setAdding(false)}
        />
      )}
      {renderList()}
    </div>
  );
}
