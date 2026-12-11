/** Keeps the project checkouts the heads read at origin's default branch, without touching the user's work (FIX-212). */
import { type Followed, Git } from "../git";

/** A head's turn waits for its fetch, so a hung one is given up far sooner than a card's. */
const FETCH_TIMEOUT_MS = 30_000;

export type HeadRepo = { name: string; path: string };

/** Why a checkout was left as it is, in words; null when there is nothing to tell. */
function describe(state: Followed): string | null {
  if (state.kind === "no_origin" || state.kind === "current") return null;
  if (state.kind === "no_branch") return `origin has no branch ${state.main} to follow`;
  const stale =
    state.unfetched && state.reason !== "fetch_failed" ? " as last fetched (fetching failed)" : "";
  const behind = `${state.behind} commit${state.behind === 1 ? "" : "s"} behind origin/${state.main}${stale}`;
  switch (state.reason) {
    case "branch":
      return `it is on ${state.branch ?? "a detached HEAD"}, not ${state.main}; ${behind}`;
    case "changes":
      return `it has uncommitted changes; ${behind}`;
    case "diverged":
      return `its ${state.main} has commits origin does not; ${behind}`;
    case "refused":
      return `git refused to fast-forward it (${state.detail ?? "no reason given"}); ${behind}`;
    case "fetch_failed":
      return `origin could not be fetched (${state.detail ?? "no reason given"}); it may be behind`;
  }
}

export class HeadCheckouts {
  /** The last sync of each checkout: they run one at a time, in the order the turns asked. */
  private readonly queue = new Map<string, Promise<unknown>>();
  /** What each session was last told about each checkout. */
  private readonly told = new Map<string, string>();
  /** Lines waiting for a session's next facts. */
  private readonly notes = new Map<string, string[]>();

  /**
   * Fast-forward each checkout where that is safe, and note for the session each one that was left behind. A state
   * is told once: again only after it changes, or after the checkout was current in between.
   */
  async sync(sessionId: string, repos: readonly HeadRepo[], options: { fetch: boolean }): Promise<void> {
    await Promise.all(
      repos.map(async (repo) => {
        const state = await this.follow(repo.path, options);
        const key = `${sessionId}\n${repo.path}`;
        const why = typeof state === "string" ? state : describe(state);
        if (why === null) {
          this.told.delete(key);
          return;
        }
        // The count of commits behind grows with every merge: it alone is not news.
        const mark =
          typeof state !== "string" && state.kind === "stuck"
            ? `${state.reason} ${state.branch} ${state.behind > 0}`
            : why;
        if (this.told.get(key) === mark) return;
        this.told.set(key, mark);
        this.notes.set(sessionId, [
          ...(this.notes.get(sessionId) ?? []),
          `${repo.name} (${repo.path}): ${why}`,
        ]);
      }),
    );
  }

  /** The lines for the session's next facts, each handed out once. */
  take(sessionId: string): string[] {
    const lines = this.notes.get(sessionId) ?? [];
    this.notes.delete(sessionId);
    return lines;
  }

  /** What the checkout was left at, or why it could not be checked: a head's turn never fails over it. */
  private follow(path: string, options: { fetch: boolean }): Promise<Followed | string> {
    const next = (this.queue.get(path) ?? Promise.resolve()).then(() =>
      new Git(path, { fetchTimeoutMs: FETCH_TIMEOUT_MS }).followOrigin(options).catch((e: unknown) => {
        const message = e instanceof Error ? e.message : String(e);
        return `it could not be brought up to date (${message.split("\n")[0]})`;
      }),
    );
    this.queue.set(path, next);
    return next;
  }
}

const instances = new WeakMap<object, HeadCheckouts>();

/** The checkouts state of one heart. */
export function headCheckouts(heart: object): HeadCheckouts {
  const found = instances.get(heart) ?? new HeadCheckouts();
  instances.set(heart, found);
  return found;
}
