import { useCallback, useEffect, useState } from "react";

export interface ApiState<T> {
  data: T | null;
  loading: boolean;
  /** Set when the request failed — never conflated with an empty result. */
  error: ApiFailure | null;
  reload: () => void;
}

export interface ApiFailure {
  /** HTTP status, or null when the request never got a response. */
  status: number | null;
}

// `path` is relative to /api/internal/v1; null skips the request.
export function useApi<T>(path: string | null): ApiState<T> {
  const [state, setState] = useState<{ data: T | null; error: ApiFailure | null }>({
    data: null,
    error: null,
  });
  const [settledPath, setSettledPath] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (path === null) return;
    const controller = new AbortController();
    fetch(`/api/internal/v1${path}`, { credentials: "same-origin", signal: controller.signal })
      .then(async (res) => {
        const next = res.ok
          ? { data: await res.json() as T, error: null }
          : { data: null, error: { status: res.status } };
        if (controller.signal.aborted) return;
        setState(next);
        setSettledPath(path);
      })
      .catch(() => {
        if (controller.signal.aborted) return;
        setState({ data: null, error: { status: null } });
        setSettledPath(path);
      });
    return () => controller.abort();
  }, [path, attempt]);

  const reload = useCallback(() => setAttempt((n) => n + 1), []);

  // Results belong to the path they were fetched for: while a new path loads, the previous
  // project's or item's data must not stay on screen. A reload of the same path keeps it.
  const settled = path !== null && settledPath === path;
  return {
    data: settled ? state.data : null,
    error: settled ? state.error : null,
    loading: path !== null && !settled,
    reload,
  };
}

export function withProject(path: string, projectId: string | null): string {
  if (!projectId) return path;
  return `${path}${path.includes("?") ? "&" : "?"}project=${encodeURIComponent(projectId)}`;
}
