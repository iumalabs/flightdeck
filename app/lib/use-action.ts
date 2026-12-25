import { useState } from "react";

export interface Notice {
  tone: "success" | "danger";
  text: string;
}

interface ActionRequest {
  method: "POST" | "PUT" | "PATCH" | "DELETE";
  /** Relative to /api/internal/v1. */
  path: string;
  /** Sent as JSON, or as is when it is FormData. */
  body?: unknown;
}

interface ActionMessages {
  success?: string;
  failure: string | ((status: number, text: string) => string);
}

// A button or form that changes something: disabled while running, and its outcome is always shown.
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);

  const run = async (
    { method, path, body }: ActionRequest,
    { success, failure }: ActionMessages,
  ): Promise<Response | null> => {
    setBusy(true);
    setNotice(null);
    try {
      const isForm = body instanceof FormData;
      const res = await fetch(`/api/internal/v1${path}`, {
        method,
        credentials: "same-origin",
        headers: body && !isForm ? { "Content-Type": "application/json" } : undefined,
        body: isForm ? body : body === undefined ? undefined : JSON.stringify(body),
      });
      if (!res.ok) {
        const reply = (await res.text()).trim();
        const text = res.status === 403 && reply === "Admin role required"
          ? "Only an admin can do this."
          : typeof failure === "string"
          ? failure
          : failure(res.status, reply);
        setNotice({ tone: "danger", text });
        return null;
      }
      if (success) setNotice({ tone: "success", text: success });
      return res;
    } catch {
      setNotice({ tone: "danger", text: "FlightDeck could not be reached. Try again." });
      return null;
    } finally {
      setBusy(false);
    }
  };

  return { busy, notice, setNotice, run };
}
