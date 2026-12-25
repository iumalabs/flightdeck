import { useAction } from "../lib/use-action.ts";
import { ActionNotice, ConfirmButton, CopyBlock, Section } from "../ui/ui.tsx";

interface Project {
  id: string;
  dsn: string;
  dsnRotating?: boolean;
}

export function DsnKey({ project, onChanged }: { project: Project; onChanged: () => void }) {
  const { busy, notice, run } = useAction();

  const rotate = async () => {
    const done = await run({ method: "POST", path: `/projects/${project.id}/dsn/rotate` }, {
      success: "New DSN created. The old one still works.",
      failure: "Couldn't create a new DSN. Reload the page and try again.",
    });
    if (done) onChanged();
  };

  const revoke = async () => {
    const done = await run({ method: "DELETE", path: `/projects/${project.id}/dsn/previous` }, {
      success: "The old DSN is revoked.",
      failure: "Couldn't revoke the old DSN. Reload the page and try again.",
    });
    if (done) onChanged();
  };

  return (
    <Section title="DSN">
      <div className="fd-card fd-card-pad fd-form">
        <CopyBlock label="DSN" code={project.dsn} />
        <div className="fd-muted">
          {project.dsnRotating
            ? "The previous DSN still works. Put the one above into every app, then revoke the old one. If the old one is being abused, revoke it now: apps still using it stop reporting."
            : "Apps use it to send data. If someone else is sending data with it, replace it: the old DSN keeps working until you revoke it."}
        </div>
        <div>
          {project.dsnRotating
            ? (
              <ConfirmButton
                key="revoke"
                label="Revoke old DSN"
                confirmLabel="Confirm revoke"
                disabled={busy}
                onConfirm={revoke}
              />
            )
            : (
              <ConfirmButton
                key="rotate"
                label="Replace DSN"
                confirmLabel="Create new DSN"
                disabled={busy}
                onConfirm={rotate}
              />
            )}
          <ActionNotice notice={notice} />
        </div>
      </div>
    </Section>
  );
}
