import { useState } from "react";
import { Button } from "../ui/ui.tsx";

// Opens a trace by its raw trace id. Not every trace is stored, so it can turn out to lead nowhere.
export function TraceButton(
  { traceId, onViewTrace }: {
    traceId: string;
    onViewTrace: (traceId: string) => Promise<boolean>;
  },
) {
  const [missing, setMissing] = useState(false);
  if (missing) return <span role="status" className="fd-muted">Trace isn't stored</span>;
  return (
    <Button
      variant="quiet"
      className="fd-button-small"
      onClick={async () => setMissing(!await onViewTrace(traceId))}
    >
      View trace →
    </Button>
  );
}
