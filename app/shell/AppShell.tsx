/// <reference path="../vite-env.d.ts" />
import { useEffect, useRef, useState } from "react";
import type { Session } from "../lib/use-session.ts";
import { useSelectedProject } from "../lib/use-selected-project.ts";
import { useApi, withProject } from "../lib/use-api.ts";
import { useTheme } from "../lib/use-theme.ts";
import type { ThemeChoice } from "../lib/use-theme.ts";
import { Link, NavigateProvider } from "../lib/navigation.tsx";
import { Button, LoadError, Loading, Segmented } from "../ui/ui.tsx";
import { Icon } from "../ui/Icon.tsx";
import { parsePathname, pathFor } from "./paths.ts";
import type { Screen } from "./paths.ts";
import { ProjectSwitcher } from "./ProjectSwitcher.tsx";
import { OverviewScreen } from "./OverviewScreen.tsx";
import { IssuesScreen } from "./IssuesScreen.tsx";
import { IssueDetailScreen } from "./IssueDetailScreen.tsx";
import { TracesScreen } from "./TracesScreen.tsx";
import { TraceDetailScreen } from "./TraceDetailScreen.tsx";
import { LogsScreen } from "./LogsScreen.tsx";
import { ReleasesScreen } from "./ReleasesScreen.tsx";
import { ReleaseDetailScreen } from "./ReleaseDetailScreen.tsx";
import { UptimeScreen } from "./UptimeScreen.tsx";
import { CheckDetailScreen } from "./CheckDetailScreen.tsx";
import { FeedbackDetailScreen, FeedbackScreen } from "./FeedbackScreen.tsx";
import { ActivityScreen } from "./ActivityScreen.tsx";
import { AlertsScreen } from "./AlertsScreen.tsx";
import { SettingsScreen } from "./SettingsScreen.tsx";
import { TelegramSettings } from "./TelegramSettings.tsx";
import { DeleteProject } from "./DeleteProject.tsx";
import { InstallSdkScreen } from "./InstallSdkScreen.tsx";

export interface AppShellProps {
  session: Session;
  signOut: () => void;
  navigate: (path: string) => void;
  pathname: string;
}

interface Project {
  id: string;
  name: string;
  dsn: string;
  dsnRotating?: boolean;
}

const LABELS: Record<Screen, string> = {
  overview: "Overview",
  issues: "Issues",
  traces: "Traces",
  logs: "Logs",
  releases: "Releases",
  uptime: "Uptime",
  feedback: "Feedback",
  alerts: "Alerts",
  activity: "Activity",
  settings: "Settings",
  setup: "Install SDK",
};

const NAV_GROUPS: { label: string; screens: Screen[] }[] = [
  { label: "Monitor", screens: ["overview", "issues", "traces", "logs"] },
  { label: "Ship", screens: ["releases", "uptime"] },
  { label: "Respond", screens: ["feedback", "alerts"] },
  { label: "Workspace", screens: ["activity", "settings", "setup"] },
];

const THEMES: { value: ThemeChoice; label: string }[] = [
  { value: "system", label: "Auto" },
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
];

function Logo() {
  return (
    <svg width="24" height="24" viewBox="0 0 64 64" fill="none" aria-hidden="true">
      <g stroke="var(--accent-text)" strokeWidth="6" strokeLinecap="round">
        <circle cx="32" cy="32" r="24" />
        <path d="M14 39H50" />
      </g>
      <path d="M32 18L38.5 28H25.5L32 18Z" fill="var(--accent-text)" />
    </svg>
  );
}

export function AppShell({ session, signOut, navigate, pathname }: AppShellProps) {
  const { screen, detailId, eventId } = parsePathname(pathname);
  const [theme, setTheme] = useTheme();

  const projectsRequest = useApi<{ projects: Project[] }>("/projects");
  // A project created in this tab, shown before the list is refetched.
  const [created, setCreated] = useState<Project[]>([]);
  const fetched = projectsRequest.data?.projects ?? null;
  const projects = fetched &&
    [...fetched, ...created.filter((p) => !fetched.some((known) => known.id === p.id))];
  const { selectedProjectId, selectProject } = useSelectedProject(projects);
  const project = projects?.find((p) => p.id === selectedProjectId) ?? null;
  const projectId = project?.id ?? null;

  const [menuOpen, setMenuOpen] = useState(false);
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const mainRef = useRef<HTMLElement>(null);
  const firstRender = useRef(true);

  useEffect(() => {
    document.title = `${LABELS[screen]} · FlightDeck`;
    setMenuOpen(false);
    // Client-side navigation does not move focus by itself, which would leave keyboard and
    // screen-reader users on an element that no longer exists.
    if (firstRender.current) firstRender.current = false;
    else mainRef.current?.focus({ preventScroll: true });
  }, [screen, detailId]);

  useEffect(() => {
    const previous = document.title;
    return () => {
      document.title = previous;
    };
  }, []);

  useEffect(() => {
    if (!menuOpen) return;
    closeButtonRef.current?.focus();
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setMenuOpen(false);
      menuButtonRef.current?.focus();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [menuOpen]);

  // Issues and log lines carry a raw trace_id, while trace pages are addressed by transaction id.
  // Resolves to false when that trace is not stored (not sampled, or past retention).
  const openTrace = async (traceId: string): Promise<boolean> => {
    try {
      const res = await fetch(
        `/api/internal/v1${
          withProject(`/traces/by-trace-id/${encodeURIComponent(traceId)}`, projectId)
        }`,
        { credentials: "same-origin" },
      );
      if (!res.ok) return false;
      const { transactionId } = await res.json() as { transactionId: string | null };
      if (!transactionId) return false;
      navigate(pathFor("traces", transactionId));
      return true;
    } catch {
      return false;
    }
  };

  const switchProject = (id: string) => {
    selectProject(id);
    // The open item belongs to the project being left.
    if (detailId) navigate(pathFor(screen));
  };

  const renderScreen = () => {
    if (projectsRequest.error) {
      return (
        <LoadError
          what="projects"
          error={projectsRequest.error}
          onRetry={projectsRequest.reload}
        />
      );
    }
    // Screens need a settled project; mounting earlier would load the default project's data first.
    if (!projects || (projects.length > 0 && !project)) return <Loading />;

    switch (screen) {
      case "overview":
        return <OverviewScreen session={session} project={project} />;
      case "issues":
        return detailId
          ? (
            <IssueDetailScreen
              key={detailId}
              issueId={detailId}
              eventId={eventId}
              projectId={projectId}
              onViewTrace={openTrace}
            />
          )
          : <IssuesScreen projectId={projectId} />;
      case "traces":
        return detailId
          ? <TraceDetailScreen transactionId={detailId} projectId={projectId} />
          : <TracesScreen projectId={projectId} />;
      case "logs":
        return <LogsScreen projectId={projectId} onViewTrace={openTrace} />;
      case "releases":
        return detailId
          ? <ReleaseDetailScreen releaseId={detailId} projectId={projectId} />
          : <ReleasesScreen projectId={projectId} />;
      case "uptime":
        return detailId
          ? <CheckDetailScreen checkId={detailId} projectId={projectId} />
          : <UptimeScreen projectId={projectId} />;
      case "feedback":
        return detailId
          ? <FeedbackDetailScreen feedbackId={detailId} projectId={projectId} />
          : <FeedbackScreen projectId={projectId} />;
      case "alerts":
        return <AlertsScreen projectId={projectId} />;
      case "activity":
        return <ActivityScreen />;
      case "settings":
        return (
          <>
            <SettingsScreen
              session={session}
              project={project}
              onProjectChanged={projectsRequest.reload}
              onProjectCreated={(next) => {
                setCreated((prev) => [...prev, next]);
                selectProject(next.id);
              }}
            />
            {session.role === "admin" && <TelegramSettings project={project} />}
            {session.role === "admin" && project && (
              <DeleteProject
                project={project}
                onDeleted={(id) => {
                  setCreated((prev) => prev.filter((p) => p.id !== id));
                  // Selected before the list reloads: a missing selection would remount the screen
                  // and lose the result shown on it.
                  const next = projects.find((p) => p.id !== id);
                  if (next) selectProject(next.id);
                  projectsRequest.reload();
                }}
              />
            )}
          </>
        );
      case "setup":
        return <InstallSdkScreen project={project} />;
    }
  };

  return (
    <NavigateProvider value={navigate}>
      <div className="fd-shell">
        <a
          href="#main"
          className="fd-skip"
          onClick={(event) => {
            event.preventDefault();
            mainRef.current?.focus();
          }}
        >
          Skip to content
        </a>

        <div className="fd-topbar">
          <button
            ref={menuButtonRef}
            type="button"
            className="fd-button fd-button-quiet fd-icon-button"
            aria-label="Open menu"
            aria-expanded={menuOpen}
            aria-controls="fd-sidebar"
            onClick={() => setMenuOpen(true)}
          >
            <Icon name="menu" size={24} />
          </button>
          <strong className="fd-truncate">{project?.name ?? "FlightDeck"}</strong>
        </div>

        {menuOpen && <div className="fd-scrim" onClick={() => setMenuOpen(false)} />}

        <div id="fd-sidebar" className="fd-sidebar" data-open={menuOpen}>
          <div className="fd-brand">
            <Link href={pathFor("overview")}>
              <Logo />
              FlightDeck
            </Link>
            <span className="fd-muted" style={{ fontSize: 12 }}>v{__APP_VERSION__}</span>
            <button
              ref={closeButtonRef}
              type="button"
              className="fd-button fd-button-quiet fd-icon-button fd-sidebar-close"
              aria-label="Close menu"
              onClick={() => {
                setMenuOpen(false);
                menuButtonRef.current?.focus();
              }}
            >
              <Icon name="close" />
            </button>
          </div>

          {projects && projects.length > 1
            ? (
              <ProjectSwitcher
                projects={projects}
                selectedProjectId={projectId}
                onSelect={switchProject}
                onCreateNew={() => navigate(pathFor("settings"))}
              />
            )
            : project && (
              <div className="fd-truncate" style={{ padding: "4px 24px", fontWeight: 600 }}>
                {project.name}
              </div>
            )}

          <nav className="fd-sidebar-scroll" aria-label="Main">
            {NAV_GROUPS.map((group) => (
              <div key={group.label}>
                <div className="fd-nav-label">{group.label}</div>
                {group.screens.map((item) => (
                  <Link
                    key={item}
                    href={pathFor(item)}
                    className="fd-nav-item"
                    aria-current={item === screen ? "page" : undefined}
                    onClick={() => setMenuOpen(false)}
                  >
                    <Icon name={item} />
                    {LABELS[item]}
                  </Link>
                ))}
              </div>
            ))}
          </nav>

          <div className="fd-user">
            <Segmented label="Theme" options={THEMES} value={theme} onChange={setTheme} />
            <div className="fd-user-row" style={{ marginTop: 10 }}>
              <span className="fd-truncate fd-muted" title={session.email}>{session.email}</span>
              <Button variant="quiet" onClick={signOut} style={{ padding: "0 8px", flex: "none" }}>
                Sign out
              </Button>
            </div>
          </div>
        </div>

        <main id="main" ref={mainRef} className="fd-main" tabIndex={-1}>
          {renderScreen()}
        </main>
      </div>
    </NavigateProvider>
  );
}
