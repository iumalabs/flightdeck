import { useState } from "react";
import { useAction } from "../lib/use-action.ts";
import { useApi, withProject } from "../lib/use-api.ts";
import { useNavigate } from "../lib/navigation.tsx";
import { formatDuration, formatPercent, parseUtc } from "../lib/format.ts";
import {
  ActionNotice,
  Badge,
  Button,
  ConfirmButton,
  Facts,
  Field,
  PageHeader,
  Section,
  TimeAgo,
} from "../ui/ui.tsx";
import { DetailPage } from "./DetailPage.tsx";
import { CheckStatus } from "./UptimeScreen.tsx";
import { pathFor } from "./paths.ts";

interface CheckDetail {
  id: string;
  name: string;
  type: string;
  target: string;
  intervalSeconds: number;
  failureThreshold: number;
  recoveryThreshold: number;
  webhookUrl: string | null;
  status: string;
  uptimePercent: number | null;
  recentRuns: {
    trigger: string;
    succeeded: boolean;
    latencyMs: number | null;
    detail: string | null;
    runAt: string;
  }[];
  incidents: Incident[];
}

export interface Incident {
  id: string;
  openedAt: string;
  resolvedAt: string | null;
}

// The same minimum the server enforces (worker/modules/uptime/create-check.ts).
const MIN_INTERVAL_SECONDS = 60;

export function IncidentStatus({ incident }: { incident: Incident }) {
  return incident.resolvedAt
    ? <Badge tone="success">resolved</Badge>
    : <Badge tone="danger" dot>open</Badge>;
}

export function IncidentTime({ incident }: { incident: Incident }) {
  const end = incident.resolvedAt ? parseUtc(incident.resolvedAt).getTime() : Date.now();
  const length = formatDuration(Math.max(0, end - parseUtc(incident.openedAt).getTime()));
  return (
    <>
      Started <TimeAgo value={incident.openedAt} />,{" "}
      {incident.resolvedAt ? `lasted ${length}` : `down for ${length}`}
    </>
  );
}

export function CheckDetailScreen(
  { checkId, projectId }: { checkId: string; projectId: string | null },
) {
  const path = withProject(`/checks/${encodeURIComponent(checkId)}`, projectId);
  const request = useApi<CheckDetail>(path);
  return (
    <DetailPage screen="uptime" back="Uptime" what="check" request={request}>
      {(check) => <CheckBody key={check.id} check={check} path={path} onChanged={request.reload} />}
    </DetailPage>
  );
}

function CheckBody(
  { check, path, onChanged }: { check: CheckDetail; path: string; onChanged: () => void },
) {
  const trigger = useAction();

  const testNow = async () => {
    const res = await trigger.run({
      method: "POST",
      path: `/checks/${encodeURIComponent(check.id)}/trigger`,
    }, { failure: "Couldn't run the check. Try again." });
    if (!res) return;
    const result = await res.json() as {
      succeeded: boolean;
      status: string;
      detail: string | null;
      incidentOpened: boolean;
      incidentResolved: boolean;
    };
    const outcome = result.incidentOpened
      ? ". Incident opened."
      : result.incidentResolved
      ? ". Incident resolved."
      : "";
    trigger.setNotice({
      tone: result.succeeded ? "success" : "danger",
      text: `${result.succeeded ? "up" : "down"} — ${result.detail ?? "no detail"}${outcome}`,
    });
    onChanged();
  };

  return (
    <>
      <PageHeader
        title={check.name}
        subtitle={
          <span className="fd-mono" style={{ overflowWrap: "anywhere" }}>{check.target}</span>
        }
        actions={
          <Button disabled={trigger.busy} onClick={testNow}>
            {trigger.busy ? "Testing…" : "Test this check now"}
          </Button>
        }
      />
      <div className="fd-section">
        <ActionNotice notice={trigger.notice} />
      </div>

      <div className="fd-detail">
        <div style={{ minWidth: 0 }}>
          <Section title="Incidents">
            {check.incidents.length === 0
              ? <p className="fd-muted">No incidents so far.</p>
              : (
                <ul className="fd-card fd-list">
                  {check.incidents.map((incident) => (
                    <li key={incident.id} className="fd-row fd-list-item fd-actions fd-incident">
                      <IncidentStatus incident={incident} />
                      <span className="fd-muted">
                        <IncidentTime incident={incident} />
                      </span>
                    </li>
                  ))}
                </ul>
              )}
          </Section>

          <Section title="Recent runs">
            {check.recentRuns.length === 0
              ? <p className="fd-muted">This check hasn't run yet.</p>
              : (
                <div className="fd-card fd-table-card">
                  <table className="fd-table">
                    <thead>
                      <tr>
                        <th scope="col">Result</th>
                        <th scope="col" className="fd-num">Response time</th>
                        <th scope="col" className="fd-num">When</th>
                      </tr>
                    </thead>
                    <tbody>
                      {check.recentRuns.map((run, i) => (
                        <tr key={i}>
                          <td>
                            <CheckStatus status={run.succeeded ? "up" : "down"} />{" "}
                            <span className="fd-muted" style={{ overflowWrap: "anywhere" }}>
                              {[run.detail, run.trigger === "interactive" ? "run by hand" : null]
                                .filter(Boolean).join(" · ")}
                            </span>
                          </td>
                          <td className="fd-num" data-label="Response time">
                            {run.latencyMs === null ? "—" : formatDuration(run.latencyMs)}
                          </td>
                          <td className="fd-num">
                            <TimeAgo value={run.runAt} />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
          </Section>

          <CheckSettings check={check} path={path} onSaved={onChanged} />
          <DeleteCheck path={path} />
        </div>

        <aside aria-label="Check facts" className="fd-card fd-card-pad fd-facts-first">
          <Facts
            facts={[
              ["Status", <CheckStatus key="status" status={check.status} />],
              ["Uptime", formatPercent(check.uptimePercent)],
              ["Type", check.type.toUpperCase()],
              ["Runs every", formatDuration(check.intervalSeconds * 1000)],
            ]}
          />
        </aside>
      </div>
    </>
  );
}

function CheckSettings(
  { check, path, onSaved }: { check: CheckDetail; path: string; onSaved: () => void },
) {
  const { busy, notice, setNotice, run } = useAction();
  const [form, setForm] = useState({
    name: check.name,
    target: check.target,
    intervalSeconds: String(check.intervalSeconds),
    failureThreshold: String(check.failureThreshold),
    recoveryThreshold: String(check.recoveryThreshold),
    webhookUrl: check.webhookUrl ?? "",
  });

  const input = (key: keyof typeof form) => ({
    className: "fd-input",
    value: form[key],
    onChange: (event: React.ChangeEvent<HTMLInputElement>) => {
      setNotice(null);
      setForm({ ...form, [key]: event.target.value });
    },
  });
  const number = (key: keyof typeof form, min: number) => ({
    ...input(key),
    type: "number",
    required: true,
    min,
    step: 1,
  });

  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    const saved = await run({
      method: "PATCH",
      path,
      body: {
        name: form.name.trim(),
        target: form.target.trim(),
        intervalSeconds: Number(form.intervalSeconds),
        failureThreshold: Number(form.failureThreshold),
        recoveryThreshold: Number(form.recoveryThreshold),
        webhookUrl: form.webhookUrl.trim() || null,
      },
    }, {
      success: "Saved.",
      failure: (status, text) =>
        status === 400 && text ? text : "Couldn't save the changes. Try again.",
    });
    if (saved) onSaved();
  };

  return (
    <Section title="Check settings">
      <form onSubmit={save} className="fd-card fd-card-pad fd-form">
        <div className="fd-fields">
          <Field label="Name">
            <input required {...input("name")} />
          </Field>
          <Field label="Address">
            <input required {...input("target")} />
          </Field>
        </div>
        <div className="fd-fields">
          <Field label="Interval (seconds)" hint="At least 60.">
            <input {...number("intervalSeconds", MIN_INTERVAL_SECONDS)} />
          </Field>
          <Field label="Failures before an incident">
            <input {...number("failureThreshold", 1)} />
          </Field>
          <Field label="Successes before it resolves">
            <input {...number("recoveryThreshold", 1)} />
          </Field>
        </div>
        <Field
          label="Webhook URL (optional)"
          hint="Receives a request when an incident opens or resolves."
        >
          <input placeholder="https://example.com/hook" {...input("webhookUrl")} />
        </Field>
        <div>
          <Button type="submit" variant="primary" disabled={busy}>
            {busy ? "Saving…" : "Save changes"}
          </Button>
          <ActionNotice notice={notice} />
        </div>
      </form>
    </Section>
  );
}

function DeleteCheck({ path }: { path: string }) {
  const navigate = useNavigate();
  const { busy, notice, run } = useAction();
  const remove = async () => {
    if (
      await run({ method: "DELETE", path }, { failure: "Couldn't delete the check. Try again." })
    ) {
      navigate(pathFor("uptime"));
    }
  };
  return (
    <Section title="Delete this check">
      <p className="fd-muted" style={{ margin: "0 0 12px" }}>
        Its runs and incidents are deleted with it. This can't be undone.
      </p>
      <ConfirmButton
        label="Delete check"
        confirmLabel="Confirm delete"
        disabled={busy}
        onConfirm={remove}
      />
      <ActionNotice notice={notice} />
    </Section>
  );
}
