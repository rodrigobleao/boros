import type { BacklogLane, InterviewEntry } from "@boros/shared";
import { useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { api } from "../lib/api";
import { useInterviewQueue, useLive } from "../lib/hooks";
import {
  actOnInterview,
  queueSections,
  queueSummary,
  setQueueMode,
  startLickAll,
  stopLickAll,
} from "../lib/interview-queue";

const deps = { request: (method: string, path: string, body?: unknown) => api(method, path, body) };
const button =
  "rounded-lg border border-border px-3 py-1 text-sm hover:bg-highlight hover:text-hover transition-colors";
const small = "text-sm text-link underline hover:text-hover transition-colors disabled:opacity-50";

/**
 * `lick all` on the board (ADR 0030): start it over a lane of the backlog, see its open interview chats and its next
 * cards, skip or drop them, switch the whole queue's mode, or stop it.
 */
export function InterviewQueue({ project, hasBacklog }: { project: string; hasBacklog: boolean }) {
  const qc = useQueryClient();
  const queue = useInterviewQueue(project);
  const live = useLive();
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  useEffect(
    () =>
      live.on((msg) => {
        if (msg.type === "interviews.updated" && msg.project === project)
          void qc.invalidateQueries({ queryKey: ["interviews", project] });
      }),
    [live, qc, project],
  );
  const run = async (action: () => Promise<unknown>) => {
    setBusy(true);
    setNote(null);
    try {
      const result = await action();
      if (typeof result === "string" && result) setNote(result);
    } catch (e) {
      setNote(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
      await qc.invalidateQueries({ queryKey: ["interviews", project] });
      await qc.invalidateQueries({ queryKey: ["state"] });
    }
  };
  const start = (lane: BacklogLane) => void run(() => startLickAll(project, lane, deps));
  const view = queue.data ?? null;
  if (!view && !hasBacklog && !note) return null;
  const { chats, upcoming, more } = queueSections(view);
  return (
    <section className="mb-4 max-w-3xl rounded-xl border border-border bg-surface p-3 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="font-semibold">Interviews</h2>
        {view ? (
          <>
            <span className="text-muted">{queueSummary(view)}</span>
            <span className="ml-auto flex gap-2">
              <button
                type="button"
                disabled={busy}
                className={button}
                onClick={() =>
                  void run(() =>
                    setQueueMode(project, view.mode === "autonomous" ? "manual" : "autonomous", deps),
                  )
                }
              >
                {view.mode === "autonomous" ? "Switch all to manual" : "Switch all to autonomous"}
              </button>
              {view.state === "running" && (
                <button
                  type="button"
                  disabled={busy}
                  className={button}
                  onClick={() => void run(() => stopLickAll(project, deps))}
                >
                  Lick stop
                </button>
              )}
            </span>
          </>
        ) : (
          <span className="ml-auto flex gap-2">
            <button type="button" disabled={busy} className={button} onClick={() => start("near-term")}>
              Lick all
            </button>
            <button type="button" disabled={busy} className={button} onClick={() => start("long-term")}>
              Lick all long-term
            </button>
          </span>
        )}
      </div>
      {note && <p className="mt-2 text-muted">{note}</p>}
      {chats.length > 0 && (
        <ul className="mt-2 divide-y divide-border">
          {chats.map((e) => (
            <Row key={e.card} project={project} entry={e} busy={busy} run={run} />
          ))}
        </ul>
      )}
      {upcoming.length > 0 && (
        <>
          <h3 className="mt-3 text-muted">Next</h3>
          <ul className="divide-y divide-border">
            {upcoming.map((e) => (
              <Row key={e.card} project={project} entry={e} busy={busy} run={run} />
            ))}
          </ul>
          {more > 0 && <p className="mt-1 text-muted">and {more} more</p>}
        </>
      )}
    </section>
  );
}

function Row({
  project,
  entry,
  busy,
  run,
}: {
  project: string;
  entry: InterviewEntry;
  busy: boolean;
  run: (action: () => Promise<unknown>) => Promise<void>;
}) {
  const label = `${entry.card} · ${entry.title}`;
  return (
    <li className="flex flex-wrap items-center gap-2 py-2">
      {entry.sessionId ? (
        <Link
          to="/p/$project/chat/$session"
          params={{ project, session: entry.sessionId }}
          className="min-w-0 flex-1 truncate text-link underline hover:text-hover transition-colors"
        >
          {label}
        </Link>
      ) : (
        <span className="min-w-0 flex-1 truncate">{label}</span>
      )}
      {entry.state === "waiting" && <span className="text-warning">waits for you</span>}
      <button
        type="button"
        disabled={busy}
        className={small}
        onClick={() => void run(() => actOnInterview(project, entry.card, "skip", deps))}
      >
        {entry.skips > 0 ? "Skip (leaves the queue)" : "Skip"}
      </button>
      <button
        type="button"
        disabled={busy}
        className={small}
        onClick={() => void run(() => actOnInterview(project, entry.card, "drop", deps))}
      >
        Drop
      </button>
    </li>
  );
}
