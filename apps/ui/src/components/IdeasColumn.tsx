import { type Idea, ideaTitle } from "@boros/shared";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { type ReactElement, type ReactNode, useEffect, useState, useSyncExternalStore } from "react";
import { api } from "../lib/api";
import { ideaOutbox, type PendingIdea } from "../lib/idea-outbox";
import { IdeasSlot } from "./BoardColumns";

const button =
  "rounded-lg border border-border px-2 py-0.5 text-sm hover:bg-highlight hover:text-hover transition-colors disabled:opacity-50";

/** The Ideas column: ideas the heart holds, and those still on this device ("Pending sync"). */
export function IdeasColumn({
  ideas,
  pending,
  busy = false,
  onInterview,
  onDelete,
  onDiscard,
}: {
  ideas: Idea[];
  pending: readonly PendingIdea[];
  busy?: boolean;
  onInterview: (id: string) => void;
  onDelete: (id: string) => void;
  /** Forgets an idea the heart refused, which stays on the device until then. */
  onDiscard: (id: string) => void;
}): ReactElement {
  return (
    <section aria-label="Ideas" className="w-72 shrink-0">
      <h2 className="mb-2 flex items-center gap-2 px-1 font-semibold">
        Ideas <span className="font-normal text-muted">{ideas.length + pending.length}</span>
      </h2>
      <ul className="flex flex-col gap-2">
        {pending.map((p) => (
          <li key={p.id} className="rounded-xl border border-dashed border-border bg-surface px-3 py-2">
            <p className="truncate font-medium">{ideaTitle(p.text)}</p>
            {p.refused === undefined ? (
              <p className="text-sm text-muted">Pending sync</p>
            ) : (
              <div className="mt-1 flex items-center gap-2">
                <p className="min-w-0 flex-1 text-sm text-muted">Not saved: {p.refused}</p>
                <button type="button" onClick={() => onDiscard(p.id)} className={button}>
                  Discard
                </button>
              </div>
            )}
          </li>
        ))}
        {ideas.map((idea) => (
          <li key={idea.id} className="rounded-xl border border-border bg-surface px-3 py-2">
            <p className="truncate font-medium">{ideaTitle(idea.text)}</p>
            <div className="mt-2 flex gap-2">
              <button type="button" disabled={busy} onClick={() => onInterview(idea.id)} className={button}>
                Interview
              </button>
              <button type="button" disabled={busy} onClick={() => onDelete(idea.id)} className={button}>
                Delete
              </button>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** The project's ideas as the column the board shows first; null while there is none. */
function useIdeasColumn(project: string): ReactNode {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const outbox = ideaOutbox();
  const pending = useSyncExternalStore(outbox.subscribe, outbox.snapshot, outbox.snapshot)
    .filter((p) => p.project === project)
    .sort((a, b) => b.savedAt - a.savedAt);
  const key = ["ideas", project] as const;
  const ideas = useQuery({
    queryKey: key,
    queryFn: () => api<Idea[]>("GET", `/api/projects/${project}/ideas`),
  });
  // An idea the heart accepted leaves the device: the column reads the heart's list again.
  const waiting = pending.length;
  // biome-ignore lint/correctness/useExhaustiveDependencies: the count of waiting ideas is what changes
  useEffect(() => {
    void qc.invalidateQueries({ queryKey: ["ideas", project] });
  }, [waiting, qc, project]);
  const [busy, setBusy] = useState(false);
  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    try {
      await work();
    } catch (e) {
      console.warn("boros: the idea could not be changed", e);
    } finally {
      setBusy(false);
      await qc.invalidateQueries({ queryKey: key });
    }
  };
  const open = ideas.data ?? [];
  if (open.length === 0 && pending.length === 0) return null;
  return (
    <IdeasColumn
      ideas={open}
      pending={pending}
      busy={busy}
      onDiscard={(id) => outbox.discard(id)}
      onDelete={(id) => void run(() => api("DELETE", `/api/projects/${project}/ideas/${id}`))}
      onInterview={(id) =>
        void run(async () => {
          const r = await api<{ session: { id: string } }>(
            "POST",
            `/api/projects/${project}/ideas/${id}/interview`,
          );
          await qc.invalidateQueries({ queryKey: ["sessions"] });
          await navigate({ to: "/p/$project/chat/$session", params: { project, session: r.session.id } });
        })
      }
    />
  );
}

/**
 * The board's body with the project's ideas as its first column. While the body shows no columns (the cards are
 * loading or could not be loaded), the Ideas column stands above it, so an idea kept on the device is never hidden.
 */
export function BoardWithIdeas({
  project,
  columnsShown,
  children,
}: {
  project: string;
  columnsShown: boolean;
  children: ReactNode;
}): ReactElement {
  const ideas = useIdeasColumn(project);
  return (
    <IdeasSlot.Provider value={ideas}>
      {!columnsShown && ideas && <div className="mb-3 flex gap-3">{ideas}</div>}
      {children}
    </IdeasSlot.Provider>
  );
}

/** Saves what was typed as an idea, without starting a head session. */
export function SaveIdeaButton({ text, onSave }: { text: string; onSave: () => void }): ReactElement {
  return (
    <button
      type="button"
      disabled={text.trim() === ""}
      onClick={onSave}
      className="rounded-xl border border-border px-3 font-semibold hover:text-hover hover:border-hover disabled:opacity-40 transition-colors"
    >
      Save as idea
    </button>
  );
}
