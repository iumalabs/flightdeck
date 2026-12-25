import { useCallback, useEffect, useRef, useState } from "react";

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

export interface ApiOptions {
  /** Loads again at this interval, and on returning to the tab after longer than that. */
  refreshMs?: number;
  /**
   * While a new path loads, the previous result stays if it was loaded under the same key: for
   * filters and paging of one list. Without it, a new path always starts empty.
   */
  keepWithin?: string;
}

interface Settled<T> {
  path: string;
  group: string | undefined;
  data: T | null;
  error: ApiFailure | null;
}

// `path` is relative to /api/internal/v1; null skips the request.
export function useApi<T>(
  path: string | null,
  { refreshMs, keepWithin }: ApiOptions = {},
): ApiState<T> {
  const [settled, setSettled] = useState<Settled<T> | null>(null);
  const [attempt, setAttempt] = useState(0);
  const automatic = useRef(false);

  useEffect(() => {
    if (path === null) return;
    const isRefresh = automatic.current;
    automatic.current = false;
    const controller = new AbortController();
    const settle = (data: T | null, error: ApiFailure | null) => {
      if (controller.signal.aborted) return;
      setSettled((previous) =>
        // A refresh that nobody asked for must not replace a working screen with an error. A 403
        // is shown: the session has ended.
        isRefresh && error && error.status !== 403 && previous?.path === path && previous.data
          ? previous
          : { path, group: keepWithin, data, error }
      );
    };
    fetch(`/api/internal/v1${path}`, { credentials: "same-origin", signal: controller.signal })
      .then(async (res) => {
        if (res.ok) settle(await res.json() as T, null);
        else settle(null, { status: res.status });
      })
      .catch(() => settle(null, { status: null }));
    return () => controller.abort();
  }, [path, keepWithin, attempt]);

  useEffect(() => {
    if (path === null || !refreshMs) return;
    let last = Date.now();
    const refresh = () => {
      if (document.hidden || Date.now() - last < refreshMs) return;
      last = Date.now();
      automatic.current = true;
      setAttempt((n) => n + 1);
    };
    // Checked more often than the interval, so that a timer firing slightly early does not skip a
    // whole round.
    const timer = setInterval(refresh, refreshMs / 4);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [path, refreshMs]);

  const reload = useCallback(() => setAttempt((n) => n + 1), []);

  // Results belong to the path they were fetched for: while a new path loads, the previous
  // project's or item's data must not stay on screen. A reload of the same path keeps it.
  const current = path !== null && settled?.path === path;
  const kept = path !== null && !current && keepWithin !== undefined &&
    settled?.group === keepWithin && settled.data !== null;
  return {
    data: current || kept ? settled!.data : null,
    error: current ? settled!.error : null,
    loading: path !== null && !current && !kept,
    reload,
  };
}

export function withProject(path: string, projectId: string | null): string {
  if (!projectId) return path;
  return `${path}${path.includes("?") ? "&" : "?"}project=${encodeURIComponent(projectId)}`;
}
