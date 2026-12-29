import { useId, useLayoutEffect, useRef, useState } from "react";
import type { ButtonHTMLAttributes, ReactElement, ReactNode } from "react";
import type { Notice } from "../lib/use-action.ts";
import type { ApiFailure } from "../lib/use-api.ts";
import { loginHref } from "../lib/login.ts";
import { formatAbsolute, formatRelative } from "../lib/format.ts";

export type Tone = "neutral" | "danger" | "warning" | "info" | "success";

export function Button(
  { variant = "default", className = "", ...rest }:
    & ButtonHTMLAttributes<HTMLButtonElement>
    & { variant?: "default" | "primary" | "quiet" | "danger" },
) {
  const modifier = variant === "default" ? "" : ` fd-button-${variant}`;
  return <button type="button" className={`fd-button${modifier} ${className}`.trim()} {...rest} />;
}

export function Badge(
  { tone = "neutral", dot = false, children }: {
    tone?: Tone;
    dot?: boolean;
    children: ReactNode;
  },
) {
  return <span className={`fd-badge fd-tone-${tone}${dot ? " fd-badge-dot" : ""}`}>{children}
  </span>;
}

const LEVEL_TONE: Record<string, Tone> = {
  fatal: "danger",
  error: "danger",
  warning: "warning",
  info: "info",
};

export function LevelBadge({ level }: { level: string }) {
  return <Badge tone={LEVEL_TONE[level] ?? "neutral"} dot>{level}</Badge>;
}

export function PageHeader(
  { title, subtitle, actions }: { title: ReactNode; subtitle?: ReactNode; actions?: ReactNode },
) {
  return (
    <header className="fd-page-header">
      <div style={{ minWidth: 0 }}>
        <h1 className="fd-h1">{title}</h1>
        {subtitle && <p className="fd-sub">{subtitle}</p>}
      </div>
      {actions}
    </header>
  );
}

export function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="fd-section">
      <h2 className="fd-h2">{title}</h2>
      {children}
    </section>
  );
}

export function Segmented<T extends string>(
  { label, options, value, onChange }: {
    label: string;
    options: { value: T; label: string }[];
    value: T;
    onChange: (value: T) => void;
  },
) {
  return (
    <div className="fd-segmented" role="group" aria-label={label}>
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          aria-pressed={option.value === value}
          onClick={() => onChange(option.value)}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

export function TimeAgo({ value }: { value: string | number }) {
  return <time title={formatAbsolute(value)}>{formatRelative(value)}</time>;
}

export function Empty(
  { title, body, action }: { title: string; body: ReactNode; action?: ReactNode },
) {
  return (
    <div className="fd-empty">
      <strong style={{ fontSize: 17 }}>{title}</strong>
      <p>{body}</p>
      {action && <div className="fd-empty-actions">{action}</div>}
    </div>
  );
}

export function Loading({ rows = 4 }: { rows?: number }) {
  return (
    <div role="status">
      <span className="fd-sr">Loading…</span>
      {Array.from({ length: rows }, (_, i) => <div key={i} className="fd-skeleton" />)}
    </div>
  );
}

export function LoadError(
  { what, error, onRetry }: { what: string; error: ApiFailure; onRetry: () => void },
) {
  // The session cookie lasts 24 hours, so an open tab outliving it is an everyday case.
  if (error.status === 403) {
    return (
      <div role="alert">
        <Empty
          title="Your session has ended"
          body="Sign in again to continue where you left off."
          action={<a href={loginHref()}>Sign in</a>}
        />
      </div>
    );
  }
  return (
    <div role="alert">
      <Empty
        title={`Couldn't load ${what}`}
        body={error.status === null
          ? "FlightDeck could not be reached. Check your connection."
          : `The server answered with an error (${error.status}).`}
        action={<Button onClick={onRetry}>Try again</Button>}
      />
    </div>
  );
}

export function CopyBlock({ code, label }: { code: string; label: string }) {
  const [status, setStatus] = useState<"idle" | "copied" | "failed">("idle");
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setStatus("copied");
    } catch {
      setStatus("failed");
    }
    setTimeout(() => setStatus("idle"), 2000);
  };
  return (
    <div className="fd-card fd-copy" style={{ overflow: "hidden" }}>
      <pre className="fd-code" tabIndex={0} aria-label={label}>{code}</pre>
      <Button onClick={copy} aria-live="polite">
        {status === "copied" ? "Copied" : status === "failed" ? "Copy failed" : "Copy"}
      </Button>
    </div>
  );
}

// A visible label, so the field still explains itself once it has a value.
export function Field(
  { label, hint, children }: { label: string; hint?: ReactNode; children: ReactElement },
) {
  return (
    <div className="fd-field">
      <label>
        <span className="fd-field-label">{label}</span>
        {children}
      </label>
      {hint && <div className="fd-muted">{hint}</div>}
    </div>
  );
}

export function ActionNotice({ notice }: { notice: Notice | null }) {
  return (
    <div role="status">
      {notice && <p className={`fd-notice fd-tone-${notice.tone}`}>{notice.text}</p>}
    </div>
  );
}

// A native modal dialog keeps focus inside, closes on Escape and returns focus to the opener. A click
// beside it does nothing: it would throw away what has been typed.
export function Dialog(
  { title, onClose, children }: { title: string; onClose: () => void; children: ReactNode },
) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  // A layout effect is cleaned up while the dialog is still in the page; closing it later would not
  // return focus.
  useLayoutEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);
  return (
    <dialog
      ref={ref}
      className="fd-dialog"
      aria-labelledby={titleId}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
    >
      <h2 id={titleId} className="fd-h2">{title}</h2>
      {children}
    </dialog>
  );
}

// Two steps for anything that cannot be undone.
export function ConfirmButton(
  { label, confirmLabel, disabled, onConfirm }: {
    label: string;
    confirmLabel: string;
    disabled?: boolean;
    onConfirm: () => void;
  },
) {
  const [asking, setAsking] = useState(false);
  if (!asking) {
    return <Button disabled={disabled} onClick={() => setAsking(true)}>{label}</Button>;
  }
  return (
    <span className="fd-actions">
      <Button
        variant="danger"
        disabled={disabled}
        autoFocus
        onClick={() => {
          setAsking(false);
          onConfirm();
        }}
      >
        {confirmLabel}
      </Button>
      <Button variant="quiet" onClick={() => setAsking(false)}>Cancel</Button>
    </span>
  );
}

export type Fact = [label: string, value: ReactNode];

export function Facts({ facts }: { facts: Fact[] }) {
  return (
    <dl className="fd-facts">
      {facts.filter(([, value]) => value !== null && value !== undefined && value !== "").map((
        [label, value],
      ) => (
        <div key={label} style={{ display: "contents" }}>
          <dt>{label}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}
