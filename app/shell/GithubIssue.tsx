import { useState } from "react";
import { useAction } from "../lib/use-action.ts";
import { withProject } from "../lib/use-api.ts";
import { Link } from "../lib/navigation.tsx";
import { ActionNotice, Button, Dialog, Field } from "../ui/ui.tsx";
import { githubIssueText, newGithubIssueUrl } from "./github-issue.ts";
import type { ReportedIssue } from "./github-issue.ts";
import { pathFor } from "./paths.ts";

export interface GithubLink {
  /** The GitHub issue created from FlightDeck. */
  githubIssue: { number: number; url: string } | null;
  /** "owner/repo" when FlightDeck can create issues there itself. */
  githubRepository: string | null;
  repositoryUrl: string | null;
}

/** Leads to the GitHub issue, or to the best way there is to create one. */
export function GithubIssueButton(
  { issueId, projectId, link, report, isAdmin, onCreated, onStale }: {
    issueId: string;
    projectId: string | null;
    link: GithubLink;
    report: ReportedIssue;
    isAdmin: boolean;
    onCreated: (number: number) => void;
    /** An attempt failed, perhaps because somebody else was faster. */
    onStale: () => void;
  },
) {
  const [open, setOpen] = useState(false);

  if (link.githubIssue) {
    return (
      <a className="fd-button" href={link.githubIssue.url} target="_blank" rel="noreferrer">
        GitHub #{link.githubIssue.number}
      </a>
    );
  }
  if (!link.repositoryUrl) {
    return isAdmin
      ? (
        <Link
          className="fd-button"
          href={pathFor("settings", "integrations")}
          title="Choose the repository, and you can create GitHub issues from here."
        >
          Connect GitHub
        </Link>
      )
      : null;
  }
  const formUrl = newGithubIssueUrl(link.repositoryUrl, report);
  if (!link.githubRepository) {
    return (
      <a
        className="fd-button"
        href={formUrl}
        target="_blank"
        rel="noreferrer"
        title="Opens a filled-in form on GitHub. Nothing is created until you submit it."
      >
        Create GitHub issue
      </a>
    );
  }
  return (
    <>
      <Button onClick={() => setOpen(true)}>Create GitHub issue</Button>
      {open && (
        <CreateDialog
          path={withProject(`/issues/${encodeURIComponent(issueId)}/github-issue`, projectId)}
          repository={link.githubRepository}
          formUrl={formUrl}
          report={report}
          onCreated={(number) => {
            setOpen(false);
            onCreated(number);
          }}
          onClose={(failed) => {
            setOpen(false);
            if (failed) onStale();
          }}
        />
      )}
    </>
  );
}

function CreateDialog(
  { path, repository, formUrl, report, onCreated, onClose }: {
    path: string;
    repository: string;
    formUrl: string;
    report: ReportedIssue;
    onCreated: (number: number) => void;
    onClose: (failed: boolean) => void;
  },
) {
  const [text, setText] = useState(() => githubIssueText(report));
  const { busy, notice, run } = useAction();
  const close = () => {
    if (!busy) onClose(notice !== null);
  };

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    const created = await run({ method: "POST", path, body: { repository, ...text } }, {
      failure: (status, reply) =>
        status === 400 || !reply ? "Couldn't create the GitHub issue. Try again." : reply,
    });
    if (created) onCreated((await created.json() as { number: number }).number);
  };

  return (
    <Dialog title="Create GitHub issue" onClose={close}>
      <form onSubmit={submit} className="fd-form">
        <p className="fd-muted" style={{ margin: 0 }}>
          Everybody who can see <strong>{repository}</strong>{" "}
          will be able to read this. Remove personal data and internal addresses first.
        </p>
        <Field label="Title">
          <input
            className="fd-input"
            required
            maxLength={256}
            value={text.title}
            onChange={(event) => setText({ ...text, title: event.target.value })}
          />
        </Field>
        <Field label="Description">
          <textarea
            className="fd-input fd-textarea"
            rows={14}
            maxLength={20_000}
            spellCheck={false}
            value={text.body}
            onChange={(event) => setText({ ...text, body: event.target.value })}
          />
        </Field>
        <div>
          <div className="fd-actions">
            <Button type="submit" variant="primary" disabled={busy}>
              {busy ? "Creating…" : "Create issue"}
            </Button>
            <Button disabled={busy} onClick={close}>Cancel</Button>
          </div>
          <ActionNotice notice={notice} />
          {notice && (
            <p style={{ margin: "8px 0 0" }}>
              <a href={formUrl} target="_blank" rel="noreferrer">Use the form on GitHub instead</a>
            </p>
          )}
        </div>
      </form>
    </Dialog>
  );
}
