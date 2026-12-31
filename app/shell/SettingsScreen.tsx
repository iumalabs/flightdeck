import { useRef, useState } from "react";
import type { Session } from "../lib/use-session.ts";
import { formatAbsolute, formatBytes, plural } from "../lib/format.ts";
import { useAction } from "../lib/use-action.ts";
import type { Notice } from "../lib/use-action.ts";
import { useApi } from "../lib/use-api.ts";
import { DsnKey } from "./DsnKey.tsx";
import {
  ActionNotice,
  Button,
  ConfirmButton,
  CopyBlock,
  Empty,
  Facts,
  Field,
  LoadError,
  Loading,
  PageHeader,
  Section,
} from "../ui/ui.tsx";
import { DeleteProject } from "./DeleteProject.tsx";
import { Members } from "./Members.tsx";
import { TelegramSettings } from "./TelegramSettings.tsx";
import { Link } from "../lib/navigation.tsx";
import { pathFor } from "./paths.ts";
import { ReleaseName } from "./ReleaseName.tsx";

interface Project {
  id: string;
  name: string;
  dsn: string;
  dsnRotating?: boolean;
}

export const SETTINGS_SECTIONS = ["project", "integrations", "people", "account"] as const;
export type SettingsSection = typeof SETTINGS_SECTIONS[number];

const SECTION_LABELS: Record<SettingsSection, string> = {
  project: "Project",
  integrations: "Integrations",
  people: "People",
  account: "Account",
};

export interface SettingsScreenProps {
  /** From the address; anything unknown shows the first section. */
  section: string | null;
  session: Session;
  project: Project | null;
  onProjectChanged: () => void;
  onProjectCreated: (project: Project) => void;
  onProjectDeleted: (id: string) => void;
}

export function SettingsScreen({ section, session, ...project }: SettingsScreenProps) {
  if (session.role !== "admin") {
    return (
      <div>
        <PageHeader title="Settings" />
        <Account session={session} />
        <p className="fd-muted">
          Project settings are managed by admins. An admin can change your role in Settings, People.
        </p>
      </div>
    );
  }
  const current = SETTINGS_SECTIONS.find((name) => name === section) ?? "project";
  return (
    <div>
      <PageHeader title="Settings" />
      <nav className="fd-tabs" aria-label="Settings sections">
        {SETTINGS_SECTIONS.map((name) => (
          <Link
            key={name}
            href={pathFor("settings", name)}
            aria-current={name === current ? "page" : undefined}
          >
            {SECTION_LABELS[name]}
          </Link>
        ))}
      </nav>
      {current === "project" && <ProjectSection {...project} />}
      {current === "integrations" && <Integrations project={project.project} />}
      {current === "people" && <Members ownSub={session.sub} />}
      {current === "account" && <Account session={session} />}
    </div>
  );
}

function Account({ session }: { session: Session }) {
  return (
    <Section title="Your account">
      <div className="fd-card fd-card-pad fd-form">
        <Facts
          facts={[["Email", session.email], ["Role", session.role], ["Identifier", session.sub]]}
        />
      </div>
    </Section>
  );
}

function ProjectName({ project, note }: { project: Project; note: string }) {
  return (
    <header style={{ marginBottom: 24 }}>
      <h2 className="fd-h1" style={{ fontSize: 22 }}>{project.name}</h2>
      <p className="fd-sub">{note}</p>
    </header>
  );
}

function ProjectSection(
  { project, onProjectChanged, onProjectCreated, onProjectDeleted }: Omit<
    SettingsScreenProps,
    "section" | "session"
  >,
) {
  return (
    <>
      {project && (
        <div key={project.id}>
          <ProjectName project={project} note="The key your app sends data with." />
          <DsnKey project={project} onChanged={onProjectChanged} />
        </div>
      )}
      <CreateProject onCreated={onProjectCreated} />
      {project && <DeleteProject project={project} onDeleted={onProjectDeleted} />}
    </>
  );
}

function Integrations({ project }: { project: Project | null }) {
  // Counts uploads made here, so the list of stored maps loads again after each one.
  const [uploads, setUploads] = useState(0);
  if (!project) {
    return (
      <Empty
        title="No project yet"
        body="Integrations belong to a project."
        action={<Link href={pathFor("settings")}>Create a project</Link>}
      />
    );
  }
  return (
    // Secrets and results shown for one project must not stay on screen for the next.
    <div key={project.id}>
      <ProjectName project={project} note="These connections belong to this project only." />
      <TelegramSettings project={project} />
      <GitHub projectId={project.id} />
      <ApiToken projectId={project.id} />
      <SourceMaps projectId={project.id} onChange={() => setUploads((n) => n + 1)} />
      <StoredSourceMaps key={uploads} projectId={project.id} />
      <LogExport projectId={project.id} />
    </div>
  );
}

interface CreatedProject extends Project {
  checks: { id: string; name: string; target: string }[];
  checksFailed: boolean;
}

function CreateProject({ onCreated }: { onCreated: (project: Project) => void }) {
  const { busy, notice, run } = useAction();
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const [hasUrl, setHasUrl] = useState(true);
  const [created, setCreated] = useState<CreatedProject | null>(null);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setCreated(null);
    const res = await run({
      method: "POST",
      path: "/projects",
      body: { name: name.trim(), ...(hasUrl ? { baseUrl: url.trim() } : {}) },
    }, {
      failure: (status) =>
        status === 409
          ? "A project with this name already exists."
          : "Couldn't create the project. Check the name and address, then try again.",
    });
    if (!res) return;
    const project = await res.json() as CreatedProject;
    setCreated(project);
    setName("");
    setUrl("");
    setHasUrl(true);
    onCreated(project);
  };

  return (
    <Section title="Create a project">
      <form onSubmit={submit} className="fd-card fd-card-pad fd-form">
        <div className="fd-fields">
          <Field label="Project name">
            <input
              className="fd-input"
              required
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
          </Field>
          <Field
            label="Service URL"
            hint={hasUrl ? "Checked every minute from the start." : "No uptime checks are added."}
          >
            <input
              className="fd-input"
              type="url"
              required={hasUrl}
              disabled={!hasUrl}
              placeholder="https://example.com"
              value={hasUrl ? url : ""}
              onChange={(event) => setUrl(event.target.value)}
            />
          </Field>
        </div>
        <label className="fd-check">
          <input
            type="checkbox"
            checked={!hasUrl}
            onChange={(event) => setHasUrl(!event.target.checked)}
          />
          This project has no public URL
        </label>
        <div>
          <Button type="submit" variant="primary" disabled={busy}>Create project</Button>
          <ActionNotice notice={notice} />
        </div>
        {created && (
          <div role="status">
            <p style={{ margin: "0 0 10px" }}>
              Project created and selected. Use this DSN in its SDK:
            </p>
            <CopyBlock code={created.dsn} label="DSN" />
            {created.checks.length > 0 && (
              <>
                <p style={{ margin: "16px 0 6px" }}>Uptime checks added:</p>
                <ul style={{ margin: 0, paddingLeft: 20 }}>
                  {created.checks.map((check) => (
                    <li key={check.id}>
                      {check.name}: <span className="fd-mono">{check.target}</span>
                    </li>
                  ))}
                </ul>
              </>
            )}
            {created.checksFailed && (
              <p className="fd-tone-danger" style={{ margin: "16px 0 0" }}>
                {created.checks.length > 0 ? "Not every" : "No"} uptime check could be added.{" "}
                <Link href={pathFor("uptime")}>Check it in Uptime</Link>
              </p>
            )}
          </div>
        )}
      </form>
    </Section>
  );
}

function SourceMaps({ projectId, onChange }: { projectId: string; onChange: () => void }) {
  const { busy, notice, run } = useAction();
  const [release, setRelease] = useState("");
  const [minifiedPath, setMinifiedPath] = useState("");
  const [uploadId, setUploadId] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const path = `/projects/${projectId}/source-maps`;

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    const file = fileRef.current?.files?.[0];
    if (!file) return;
    const body = new FormData();
    body.set("release", release.trim());
    body.set("minifiedPathPattern", minifiedPath.trim());
    body.set("file", file);
    const res = await run({ method: "POST", path, body }, {
      success: "Uploaded.",
      failure: (status) =>
        status === 413 ? "The file is too large." : "Couldn't upload the source map. Try again.",
    });
    if (!res) return;
    setUploadId((await res.json() as { id: string }).id);
    onChange();
    setRelease("");
    setMinifiedPath("");
    if (fileRef.current) fileRef.current.value = "";
  };

  const undo = async () => {
    const removed = await run({ method: "DELETE", path: `${path}/${uploadId}` }, {
      success: "Source map deleted.",
      failure: "Couldn't delete the source map. Try again.",
    });
    if (!removed) return;
    setUploadId(null);
    onChange();
  };

  return (
    <Section title="Upload a source map">
      <form onSubmit={submit} className="fd-card fd-card-pad fd-form">
        <div className="fd-muted">
          Shows original code in stack traces. For builds in CI, upload with sentry-cli instead.
        </div>
        <div className="fd-fields">
          <Field label="Release">
            <input
              className="fd-input"
              required
              placeholder="1.4.2"
              value={release}
              onChange={(event) => setRelease(event.target.value)}
            />
          </Field>
          <Field label="Path of the minified file">
            <input
              className="fd-input"
              required
              placeholder="app.min.js"
              value={minifiedPath}
              onChange={(event) => setMinifiedPath(event.target.value)}
            />
          </Field>
        </div>
        <Field label="Source map file">
          <input ref={fileRef} type="file" accept=".map,application/json" required />
        </Field>
        <div>
          <div className="fd-actions">
            <Button type="submit" variant="primary" disabled={busy}>Upload</Button>
            {uploadId && <Button disabled={busy} onClick={undo}>Delete this upload</Button>}
          </div>
          <ActionNotice notice={notice} />
        </div>
      </form>
    </Section>
  );
}

interface SourceMapUpload {
  releaseId: string | null;
  release: string | null;
  uploadedAt: string;
  files: number;
  bytes: number | null;
}

// issue #240 — maps stay until their release or project is deleted, and maps stored by debug id
// have no release, so this is where old uploads are seen and deleted.
function StoredSourceMaps({ projectId }: { projectId: string }) {
  const { busy, notice, run } = useAction();
  const path = `/projects/${projectId}/source-maps`;
  const uploads = useApi<SourceMapUpload[]>(path);
  const list = uploads.data ?? [];
  const total = list.reduce((sum, upload) => sum + (upload.bytes ?? 0), 0);
  const files = list.reduce((sum, upload) => sum + upload.files, 0);

  const remove = async (upload: SourceMapUpload) => {
    const query = new URLSearchParams({
      releaseId: upload.releaseId ?? "",
      uploadedAt: upload.uploadedAt,
    });
    const removed = await run({ method: "DELETE", path: `${path}?${query}` }, {
      success: `Deleted ${plural(upload.files, "source map")}.`,
      failure: "Couldn't delete the source maps. Try again.",
    });
    if (removed) uploads.reload();
  };

  return (
    <Section title="Stored source maps">
      <div className="fd-card fd-card-pad fd-form">
        <div className="fd-muted">
          Maps are only read when an error arrives. Delete the uploads of builds that nobody runs
          any more.
        </div>
        {uploads.loading && <Loading rows={2} />}
        {uploads.error && (
          <div className="fd-actions">
            <span>Couldn't load the stored source maps.</span>
            <Button onClick={uploads.reload}>Try again</Button>
          </div>
        )}
        {uploads.data?.length === 0 && <div className="fd-muted">No source maps stored.</div>}
        {list.length > 0 && (
          <>
            <div>
              {plural(files, "source map")}, {formatBytes(total)}
              {list.some((upload) => upload.bytes === null) && " so far"}
            </div>
            <ul className="fd-list" aria-label="Source map uploads">
              {list.map((upload) => (
                <li key={`${upload.releaseId}|${upload.uploadedAt}`} className="fd-row fd-token">
                  <span>
                    {upload.release
                      ? (
                        <>
                          Release <ReleaseName version={upload.release} />
                        </>
                      )
                      : "No release"}
                    {" · "}
                    {plural(upload.files, "file")}
                    {upload.bytes !== null && `, ${formatBytes(upload.bytes)}`}
                    <span className="fd-muted">
                      {` · uploaded ${formatAbsolute(upload.uploadedAt)}`}
                    </span>
                  </span>
                  <ConfirmButton
                    label="Delete"
                    confirmLabel="Confirm delete"
                    disabled={busy}
                    onConfirm={() =>
                      remove(upload)}
                  />
                </li>
              ))}
            </ul>
          </>
        )}
        <ActionNotice notice={notice} />
      </div>
    </Section>
  );
}

interface RepositoryConnection {
  owner: string;
  repo: string;
  installationId: string | null;
}

function GitHub({ projectId }: { projectId: string }) {
  const path = `/projects/${projectId}/github`;
  const request = useApi<{ connection: RepositoryConnection | null }>(path);
  const { busy, notice, run } = useAction();

  const connect = async (body: { owner: string; repo: string; installationId?: string }) => {
    const connected = await run({ method: "POST", path: `${path}/connect`, body }, {
      success: "Repository connected.",
      // The server explains what is wrong with the values (issue #98).
      failure: (_status, text) => text || "Couldn't connect the repository. Try again.",
    });
    if (connected) request.reload();
  };

  const disconnect = async () => {
    const disconnected = await run({ method: "DELETE", path }, {
      success: "Repository disconnected.",
      failure: "Couldn't disconnect the repository. Try again.",
    });
    if (disconnected) request.reload();
  };

  const connection = request.data?.connection ?? null;
  return (
    <Section title="GitHub">
      {request.loading && <Loading rows={1} />}
      {request.error && (
        <LoadError
          what="the GitHub connection"
          error={request.error}
          onRetry={request.reload}
        />
      )}
      {request.data && (
        <GitHubForm
          // Starts again from the stored values after each change.
          key={JSON.stringify(connection)}
          connection={connection}
          busy={busy}
          notice={notice}
          onConnect={connect}
          onDisconnect={disconnect}
        />
      )}
    </Section>
  );
}

function GitHubForm(
  { connection, busy, notice, onConnect, onDisconnect }: {
    connection: RepositoryConnection | null;
    busy: boolean;
    notice: Notice | null;
    onConnect: (body: { owner: string; repo: string; installationId?: string }) => void;
    onDisconnect: () => void;
  },
) {
  const [owner, setOwner] = useState(connection?.owner ?? "");
  const [repo, setRepo] = useState(connection?.repo ?? "");
  const [installationId, setInstallationId] = useState(connection?.installationId ?? "");

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    const id = installationId.trim();
    onConnect({
      owner: owner.trim(),
      repo: repo.trim(),
      ...(id ? { installationId: id } : {}),
    });
  };

  const name = connection && `${connection.owner}/${connection.repo}`;
  return (
    <form onSubmit={submit} className="fd-card fd-card-pad fd-form">
      {name
        ? (
          <div>
            Connected to{" "}
            <a href={`https://github.com/${name}`} target="_blank" rel="noreferrer">{name}</a>.{" "}
            <span className="fd-muted">
              {connection.installationId
                ? "Suspect commits are on, and issues can be created from FlightDeck."
                : "Open the link to check that the address is right."}
            </span>
          </div>
        )
        : (
          <div className="fd-muted">
            Adds a button to each issue that fills in a GitHub issue for you.
          </div>
        )}
      <div className="fd-fields">
        <Field label="Owner">
          <input
            className="fd-input"
            required
            placeholder="iumalabs"
            value={owner}
            onChange={(event) => setOwner(event.target.value)}
          />
        </Field>
        <Field label="Repository">
          <input
            className="fd-input"
            required
            placeholder="flightdeck"
            value={repo}
            onChange={(event) => setRepo(event.target.value)}
          />
        </Field>
      </div>
      <Field
        label="Installation ID (optional)"
        hint="Also names the commit that likely caused an issue, and creates GitHub issues without leaving FlightDeck. Install FlightDeck's GitHub App for the repository first: the ID is the number at the end of the address of the installation's settings page on GitHub."
      >
        <input
          className="fd-input"
          inputMode="numeric"
          value={installationId}
          onChange={(event) => setInstallationId(event.target.value)}
        />
      </Field>
      <div>
        <div className="fd-actions">
          <Button type="submit" variant="primary" disabled={busy}>
            {connection ? "Save" : "Connect repository"}
          </Button>
          {connection && (
            <ConfirmButton
              label="Disconnect repository"
              confirmLabel="Confirm disconnect"
              disabled={busy}
              onConfirm={onDisconnect}
            />
          )}
        </div>
        <ActionNotice notice={notice} />
      </div>
    </form>
  );
}

interface ActiveToken {
  id: string;
  createdAt: string;
  createdBy: string | null;
}

function ApiToken({ projectId }: { projectId: string }) {
  const { busy, notice, run } = useAction();
  const [token, setToken] = useState<{ id: string; token: string } | null>(null);
  const path = `/projects/${projectId}/api-tokens`;
  const active = useApi<ActiveToken[]>(path);

  const generate = async () => {
    const res = await run({ method: "POST", path }, {
      failure: "Couldn't create a token. Try again.",
    });
    if (!res) return;
    setToken(await res.json());
    active.reload();
  };

  const revoke = async (id: string) => {
    const revoked = await run({ method: "DELETE", path: `${path}/${id}` }, {
      success: "Token revoked.",
      failure: "Couldn't revoke the token. Try again.",
    });
    if (!revoked) return;
    if (token?.id === id) setToken(null);
    active.reload();
  };

  return (
    <Section title="sentry-cli tokens">
      <div className="fd-card fd-card-pad fd-form">
        <div className="fd-muted">
          Let sentry-cli create releases and upload source maps. Pass one as{" "}
          <code className="fd-mono">SENTRY_AUTH_TOKEN</code>, with{" "}
          <code className="fd-mono">SENTRY_URL</code> set to this site.
        </div>
        {token && (
          <div role="status">
            <p style={{ margin: "0 0 10px" }}>Copy the token now: it is shown only once.</p>
            <CopyBlock code={token.token} label="API token" />
          </div>
        )}
        <div>
          <Button variant="primary" disabled={busy} onClick={generate}>Generate token</Button>
          <ActionNotice notice={notice} />
        </div>
        {active.error && (
          <div className="fd-actions">
            <span>Couldn't load the active tokens.</span>
            <Button onClick={active.reload}>Try again</Button>
          </div>
        )}
        {active.data?.length === 0 && <div className="fd-muted">No active tokens.</div>}
        {active.data && active.data.length > 0 && (
          <ul className="fd-list" aria-label="Active tokens">
            {active.data.map((item) => (
              <li key={item.id} className="fd-row fd-token">
                <span>
                  Created {formatAbsolute(item.createdAt)}
                  {item.createdBy && ` by ${item.createdBy}`}
                  {item.id === token?.id && " (shown above)"}
                </span>
                <ConfirmButton
                  label="Revoke"
                  confirmLabel="Confirm revoke"
                  disabled={busy}
                  onConfirm={() => revoke(item.id)}
                />
              </li>
            ))}
          </ul>
        )}
      </div>
    </Section>
  );
}

interface ExportCredential {
  accessKeyId: string;
  secretAccessKey: string;
  endpoint: string;
  bucket: string;
}

function LogExport({ projectId }: { projectId: string }) {
  const { busy, notice, run } = useAction();
  const [credential, setCredential] = useState<ExportCredential | null>(null);
  const path = `/projects/${projectId}/log-export/credential`;

  const generate = async () => {
    const res = await run({ method: "POST", path }, {
      failure: "Couldn't create credentials. Try again.",
    });
    if (res) setCredential(await res.json());
  };

  const revoke = async () => {
    const revoked = await run({ method: "DELETE", path }, {
      success: "Export access revoked.",
      failure: "Couldn't revoke access. Try again.",
    });
    if (revoked) setCredential(null);
  };

  return (
    <Section title="Log export">
      <div className="fd-card fd-card-pad fd-form">
        <div className="fd-muted">
          Gives an S3-compatible client access to this project's stored logs.
        </div>
        {credential && (
          <div role="status">
            <p style={{ margin: "0 0 10px" }}>Copy these now: the secret is shown only once.</p>
            <CopyBlock
              label="Export credentials"
              code={[
                `Access key ID: ${credential.accessKeyId}`,
                `Secret access key: ${credential.secretAccessKey}`,
                `Endpoint: ${credential.endpoint}`,
                `Bucket: ${credential.bucket}`,
              ].join("\n")}
            />
          </div>
        )}
        <div>
          <div className="fd-actions">
            <Button variant="primary" disabled={busy} onClick={generate}>
              Generate credentials
            </Button>
            <ConfirmButton
              label="Revoke access"
              confirmLabel="Confirm revoke"
              disabled={busy}
              onConfirm={revoke}
            />
          </div>
          <ActionNotice notice={notice} />
        </div>
      </div>
    </Section>
  );
}
