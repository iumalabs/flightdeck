import { useState } from "react";
import { useAction } from "../lib/use-action.ts";
import { ActionNotice, Button, Field, Section } from "../ui/ui.tsx";

interface Project {
  id: string;
  name: string;
}

// Not keyed by project: the result has to stay on screen after another project takes its place.
export function DeleteProject(
  { project, onDeleted }: { project: Project; onDeleted: (id: string) => void },
) {
  const { busy, notice, run } = useAction();
  const [typed, setTyped] = useState("");

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    const deleted = await run({ method: "DELETE", path: `/projects/${project.id}` }, {
      success: `Project ${project.name} deleted.`,
      failure: (status) =>
        status === 502
          ? "Couldn't revoke log export access, so nothing was deleted. Try again."
          : "Couldn't finish deleting the project. Try again.",
    });
    if (!deleted) return;
    setTyped("");
    onDeleted(project.id);
  };

  return (
    <Section title="Delete project">
      <form onSubmit={submit} className="fd-card fd-card-pad fd-form">
        <div className="fd-muted">
          Permanently deletes <strong>{project.name}</strong>{" "}
          with its issues, traces, logs, releases, checks and settings. Apps that use its DSN can no
          longer send data. Log copies made for export stay in their R2 bucket.
        </div>
        <Field label={`Type ${project.name} to confirm`}>
          <input
            className="fd-input"
            autoComplete="off"
            value={typed}
            onChange={(event) => setTyped(event.target.value)}
          />
        </Field>
        <div>
          <Button
            type="submit"
            variant="danger"
            disabled={busy || typed.trim() !== project.name.trim()}
          >
            Delete project
          </Button>
          <ActionNotice notice={notice} />
        </div>
      </form>
    </Section>
  );
}
