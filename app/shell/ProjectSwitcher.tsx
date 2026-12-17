import { useEffect, useRef, useState } from "react";
import type { KeyboardEvent } from "react";
import { Icon } from "../ui/Icon.tsx";
import type { Project } from "../lib/use-selected-project.ts";

// A native <select>'s popup cannot be themed (issue #38), so this is a custom listbox with the
// keyboard behavior a native one would have: arrows, Home/End, Enter, Escape, Tab closes.
export function ProjectSwitcher(
  { projects, selectedProjectId, onSelect, onCreateNew }: {
    projects: Project[];
    selectedProjectId: string | null;
    onSelect: (id: string) => void;
    onCreateNew: () => void;
  },
) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const current = projects.find((p) => p.id === selectedProjectId);

  useEffect(() => {
    if (!open) return;
    listRef.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.focus();
    const onPointerDown = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [open]);

  const close = () => {
    setOpen(false);
    buttonRef.current?.focus();
  };

  const onMenuKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Escape") {
      event.stopPropagation();
      close();
      return;
    }
    const items = [
      ...event.currentTarget.querySelectorAll<HTMLElement>("button"),
    ];
    const index = items.indexOf(document.activeElement as HTMLElement);
    const next = event.key === "ArrowDown"
      ? Math.min(index + 1, items.length - 1)
      : event.key === "ArrowUp"
      ? Math.max(index - 1, 0)
      : event.key === "Home"
      ? 0
      : event.key === "End"
      ? items.length - 1
      : null;
    if (next === null) return;
    event.preventDefault();
    items[next].focus();
  };

  return (
    <div
      ref={rootRef}
      className="fd-switcher"
      onBlur={(event) => {
        if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) {
          setOpen(false);
        }
      }}
    >
      <button
        ref={buttonRef}
        type="button"
        className="fd-switcher-button"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label="Switch project"
        onClick={() => setOpen((value) => !value)}
      >
        <span className="fd-truncate" style={{ flex: 1 }}>{current?.name ?? "Select project"}</span>
        <Icon name="chevron" size={18} />
      </button>

      {open && (
        <div className="fd-switcher-menu" onKeyDown={onMenuKeyDown}>
          <div ref={listRef} role="listbox" aria-label="Projects" className="fd-switcher-list">
            {projects.map((project) => (
              <button
                key={project.id}
                type="button"
                role="option"
                aria-selected={project.id === selectedProjectId}
                className="fd-switcher-option"
                onClick={() => {
                  onSelect(project.id);
                  close();
                }}
              >
                <span className="fd-truncate">{project.name}</span>
                {project.id === selectedProjectId && <Icon name="check" size={18} />}
              </button>
            ))}
          </div>
          <button
            type="button"
            className="fd-switcher-option"
            style={{ borderTop: "1px solid var(--line)", color: "var(--accent-text)" }}
            onClick={() => {
              setOpen(false);
              onCreateNew();
            }}
          >
            New project
          </button>
        </div>
      )}
    </div>
  );
}
