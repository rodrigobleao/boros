import { type GoalItem, type ServerMessage, Watch } from "@boros/shared";
import type { QueryClient, QueryFunctionContext } from "@tanstack/react-query";
import { api } from "./api";

/** Where a project's active watches and goals are kept: one query, so every chat of the project shares it. */
export const watchesKey = (project: string): readonly ["watches", string] => ["watches", project];

/**
 * How many live lists each project has received. A snapshot remembers the count when it starts: a live list that
 * arrived while it was in flight is newer than its answer, so the snapshot yields to it instead of overwriting it.
 */
const liveCount = new Map<string, number>();

/** The heart's answer, read through its schema: the list reaches the chat only as watches. */
async function askWatches(project: string): Promise<Watch[]> {
  const raw = await api<unknown>("GET", `/api/projects/${encodeURIComponent(project)}/watches`);
  const parsed = Watch.array().safeParse(raw);
  if (!parsed.success) throw new Error(`The heart's watches of ${project} could not be read.`);
  return parsed.data;
}

/**
 * The project's active watches and goals, asked from the heart. A chat asks when it opens, and the live connection
 * invalidates every query when it comes back (lib/live.ts), so a goal that changed or ended while nothing listened
 * is corrected then; between the two, `applyWatches` keeps the list level with the heart's events.
 */
export function watchesQuery(
  project: string,
  fetchWatches: (project: string) => Promise<Watch[]> = askWatches,
): {
  queryKey: readonly ["watches", string];
  queryFn: (ctx: QueryFunctionContext<readonly ["watches", string]>) => Promise<Watch[]>;
  staleTime: 0;
  refetchOnMount: "always";
} {
  // Never served from an old visit: no chat was listening to the heart's events while this one was closed.
  return {
    queryKey: watchesKey(project),
    queryFn: async ({ client }) => {
      const key = watchesKey(project);
      const before = liveCount.get(project) ?? 0;
      let snapshot: Watch[];
      let query: ReturnType<ReturnType<QueryClient["getQueryCache"]>["find"]>;
      do {
        // The query's own mark, cleared before each request: react-query sets it when the list is invalidated (the
        // socket came back, lib/live.ts), but only while it is clear, and it keeps a first request that is still
        // in flight instead of starting another. Clearing it here makes every reconnect during a request visible,
        // the second one as much as the first.
        query = client.getQueryCache().find({ queryKey: key });
        query?.setState({ isInvalidated: false });
        snapshot = await fetchWatches(project);
        // Invalidated while it was in flight: this answer may be older than what was missed, so ask again.
      } while (query?.state.isInvalidated);
      // A live update landed while the snapshot was in flight: it is newer, keep what it wrote.
      if ((liveCount.get(project) ?? 0) !== before) return client.getQueryData<Watch[]>(key) ?? snapshot;
      return snapshot;
    },
    staleTime: 0,
    refetchOnMount: "always",
  };
}

/** Takes a live message: `watches.updated` replaces the project's whole list. Returns whether it was one of ours. */
export function applyWatches(qc: QueryClient, msg: ServerMessage): boolean {
  if (msg.type !== "watches.updated") return false;
  liveCount.set(msg.project, (liveCount.get(msg.project) ?? 0) + 1);
  qc.setQueryData<Watch[]>(watchesKey(msg.project), msg.watches);
  return true;
}

/** Where a chat's messages are kept (lib/hooks.ts useMessages). */
const messagesKey = (sessionId: string): readonly ["messages", string] => ["messages", sessionId];

/** The chats whose messages are being asked again, and whether something arrived meanwhile that asks once more. */
const reloading = new Map<string, { done: Promise<void>; again: boolean }>();

/**
 * Takes a live message in an open chat of `project`. A chat whose messages are still being read for the first time
 * cannot take a line live (lib/live.ts adds a message only to a list that is loaded), and the answer on its way may
 * have been read before the line was written. So the chat's messages are asked again, for either sign that a line
 * may have been missed: a message of this chat that arrived while its list was not loaded, and a list of watches
 * (a goal or watch of this chat may just have ended, with its ending line written around it). The pin never leaves
 * a chat that misses the line saying why.
 *
 * One reload runs at a time, and what arrives during it asks for another once it ends, whatever it loaded: its
 * answer may have been read before that second line (two goals ending one after the other). A chat whose messages
 * are loaded, with no reload under way, got the line live and asks nothing.
 */
export function takeWatches(
  qc: QueryClient,
  msg: ServerMessage,
  project: string,
  sessionId: string | undefined,
): Promise<void> {
  const listed = applyWatches(qc, msg) && msg.type === "watches.updated" && msg.project === project;
  const line = msg.type === "chat.message" && msg.message.sessionId === sessionId;
  if (!sessionId || (!listed && !line)) return Promise.resolve();
  const key = messagesKey(sessionId);
  const running = reloading.get(sessionId);
  if (running) {
    running.again = true;
    return running.done;
  }
  if (qc.getQueryData(key) !== undefined) return Promise.resolve();
  const reload = { done: Promise.resolve(), again: true };
  reload.done = (async () => {
    while (reload.again) {
      reload.again = false;
      // The request in flight is dropped, not awaited: its answer may be older than the line.
      await qc.cancelQueries({ queryKey: key });
      await qc.invalidateQueries({ queryKey: key });
    }
  })().finally(() => reloading.delete(sessionId));
  reloading.set(sessionId, reload);
  return reload.done;
}

/** What a chat pins: the active goals and watches registered in it. */
export function pinnedFor(watches: Watch[], sessionId: string | undefined): Watch[] {
  return watches.filter((w) => w.session === sessionId);
}

const MARK: Record<string, string> = {
  done: "✓",
  cancelled: "✗",
  blocked: "!",
  in_progress: "…",
  review: "…",
  merging: "…",
};

/** One checklist line of a goal: the mark, the card, its state and why it waits. */
export function goalLine(item: GoalItem): string {
  const mark = MARK[item.status ?? ""] ?? "○";
  const state = item.status ? item.status.replace(/_/g, " ") : "unknown";
  return `${mark} ${item.card} ${item.title} — ${state}${item.waiting ? ` (${item.waiting})` : ""}`;
}

/**
 * The heading of a pinned entry. An entry is pinned only while it waits: when it ends it leaves, and the one line
 * the heart writes in the chat (a goal's "done in 2 h", an expiry) or the turn a watch wakes is its end.
 */
export function watchHeading(w: Watch): string {
  return w.kind === "goal" ? `Goal: ${w.title}` : `Watching: ${w.title}`;
}
