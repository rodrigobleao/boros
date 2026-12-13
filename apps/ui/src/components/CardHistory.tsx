import type { HistoryAttempt } from "@boros/shared";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useReducer, useState } from "react";
import { api } from "../lib/api";
import { loadHistory, loadSessionRows, OnDemand, OUTCOME_LABEL } from "../lib/card-history";
import { StoredMessage } from "./chat/Messages";
import { ToolGroup } from "./chat/ToolGroup";

const when = (iso: string): string => new Date(iso).toLocaleString();
const request = (method: string, path: string) => api<unknown>(method, path);

function Failure({ text, onRetry }: { text: string; onRetry: () => void }) {
  return (
    <p role="alert" className="text-danger">
      {text}{" "}
      <button type="button" onClick={onRetry} className="text-link underline hover:text-hover">
        Try again
      </button>
    </p>
  );
}

/** One session's conversation, fetched when first shown; tool calls stay folded. */
function SessionLog({
  sessionId,
  logs,
}: {
  sessionId: string;
  logs: OnDemand<Awaited<ReturnType<typeof loadSessionRows>>>;
}) {
  useEffect(() => {
    void logs.open(sessionId);
  }, [logs, sessionId]);
  const load = logs.get(sessionId);
  if (load.state === "failed")
    return (
      <Failure text={`Could not load the log: ${load.error}`} onRetry={() => void logs.retry(sessionId)} />
    );
  if (load.state !== "loaded")
    return (
      <p role="status" className="text-muted">
        Loading…
      </p>
    );
  if (load.data.length === 0) return <p className="text-muted">Nothing was said.</p>;
  return (
    <div role="log" aria-label={`Log of ${sessionId}`} className="flex flex-col gap-2">
      {load.data.map((row) =>
        row.kind === "tools" ? (
          <ToolGroup key={row.key} calls={row.calls} />
        ) : row.item.kind === "stored" ? (
          <StoredMessage key={row.key} message={row.item.message} ended />
        ) : null,
      )}
    </div>
  );
}

function Attempt({
  attempt,
  logs,
}: {
  attempt: HistoryAttempt;
  logs: OnDemand<Awaited<ReturnType<typeof loadSessionRows>>>;
}) {
  const [open, setOpen] = useState(false);
  return (
    <details className="rounded-lg border border-border p-2" onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary className="cursor-pointer hover:text-hover">
        <span className="font-semibold">{OUTCOME_LABEL[attempt.outcome]}</span>{" "}
        <span className="text-muted">
          {when(attempt.startedAt)} → {attempt.endedAt ? when(attempt.endedAt) : "now"}
        </span>
        {attempt.reason && <span className="block text-muted">{attempt.reason}</span>}
      </summary>
      {/* Mounted only once opened: nothing is fetched before. */}
      {open && (
        <div className="mt-2 flex flex-col gap-3">
          {attempt.sessions.length === 0 && <p className="text-muted">No conversation was stored.</p>}
          {attempt.sessions.map((s) => (
            <OpenedSession key={s} sessionId={s} logs={logs} />
          ))}
        </div>
      )}
    </details>
  );
}

/** Mounted only inside an opened toggle's content, so nothing is fetched before it opens. */
function OpenedSession({
  sessionId,
  logs,
}: {
  sessionId: string;
  logs: OnDemand<Awaited<ReturnType<typeof loadSessionRows>>>;
}) {
  return (
    <section>
      <h4 className="mb-1 font-mono text-xs text-muted">{sessionId}</h4>
      <SessionLog sessionId={sessionId} logs={logs} />
    </section>
  );
}

/** The History tab: every attempt of the card, newest first, with its conversations on demand. */
export function CardHistory({ project, id }: { project: string; id: string }) {
  const [, rerender] = useReducer((n: number) => n + 1, 0);
  const logs = useMemo(() => new OnDemand((s: string) => loadSessionRows(request, s), rerender), []);
  const history = useQuery({
    queryKey: ["card-history", project, id],
    queryFn: () => loadHistory(request, project, id),
  });
  if (history.isPending)
    return (
      <p role="status" className="text-muted">
        Loading…
      </p>
    );
  if (history.error)
    return (
      <Failure
        text={`Could not load the history: ${history.error.message}`}
        onRetry={() => void history.refetch()}
      />
    );
  if (history.data.length === 0) return <p className="text-muted">This card never ran.</p>;
  return (
    <div className="flex flex-col gap-2">
      {history.data.map((a) => (
        <Attempt key={a.startedAt} attempt={a} logs={logs} />
      ))}
    </div>
  );
}
