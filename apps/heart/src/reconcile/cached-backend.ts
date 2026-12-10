import { Card, CardStatus, type Project } from "@boros/shared";
import { z } from "zod";
import type { CardChanges, CardsBackend, CheckRun, CheckState, PullRequestState } from "../core/backend";

/** A card write that waits in the outbox while boros is offline (FIX-77), applied in order when it is back. */
export const QueuedWrite = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("setStatus"), project: z.string(), card: Card, status: CardStatus }),
  z.object({ kind: z.literal("updateCard"), project: z.string(), card: Card }),
  z.object({ kind: z.literal("comment"), project: z.string(), card: Card, body: z.string() }),
]);
export type QueuedWrite = z.infer<typeof QueuedWrite>;

/** Where writes wait while boros is offline. */
export interface WriteOutbox {
  /** Whether writes wait now (offline, or earlier writes still queued): they never overtake each other. */
  holdsWrites(): boolean;
  /** Whether a write failed because boros is offline (it is queued then) rather than for another reason. */
  failed(e: unknown): Promise<"offline" | "online" | "other">;
  enqueue(write: QueuedWrite): void;
}

/** What the cache hears about boros's own writes, once each has succeeded. */
export interface CacheWrites {
  /** A card boros created or rewrote: the cache takes it as written. */
  card(project: Project, card: Card): void;
  /** A card boros moved to another status. */
  status(project: Project, card: Card, status: CardStatus): void;
  /** boros changed something of the project on GitHub (a card, a merge, a closed pull request). */
  changed(project: Project): void;
  /** CI finished on a card's branch. */
  checked(project: Project, card: Card, state: CheckState): void;
}

/**
 * The backend the heart and its services write through: every write that succeeds is in the local card cache at
 * once, and tells the reconciler to look at GitHub again. Reads and other calls go straight to the backend.
 */
export class CachedBackend implements CardsBackend {
  readonly changes?: (project: Project, etags: Record<string, string>) => Promise<CardChanges>;

  constructor(
    private readonly inner: CardsBackend,
    private readonly on: CacheWrites,
    /** Absent, a failed write throws as it always did. */
    private readonly outbox?: WriteOutbox,
  ) {
    const changes = inner.changes?.bind(inner);
    if (changes) this.changes = changes;
  }

  listCards(project: Project): Promise<Card[]> {
    return this.inner.listCards(project);
  }

  async createCard(project: Project, card: Card): Promise<Card> {
    const created = await this.inner.createCard(project, card);
    this.on.card(project, created);
    this.on.changed(project);
    return created;
  }

  async setStatus(project: Project, card: Card, status: CardStatus): Promise<void> {
    await this.write({ kind: "setStatus", project: project.slug, card, status }, () =>
      this.inner.setStatus(project, card, status),
    );
    this.on.status(project, card, status);
    this.on.changed(project);
  }

  async updateCard(project: Project, card: Card): Promise<void> {
    await this.write({ kind: "updateCard", project: project.slug, card }, () =>
      this.inner.updateCard(project, card),
    );
    this.on.card(project, card);
    this.on.changed(project);
  }

  comment(project: Project, card: Card, body: string): Promise<void> {
    return this.write({ kind: "comment", project: project.slug, card, body }, () =>
      this.inner.comment(project, card, body),
    );
  }

  /**
   * Run a write, or queue it while boros is offline: the cache takes it at once, GitHub when the connection returns.
   * A write that fails for any other reason throws as before.
   */
  private async write(queued: QueuedWrite, run: () => Promise<void>): Promise<void> {
    const outbox = this.outbox;
    if (outbox?.holdsWrites()) {
      outbox.enqueue(queued);
      return;
    }
    try {
      await run();
    } catch (e) {
      if (!outbox || (await outbox.failed(e)) !== "offline") throw e;
      outbox.enqueue(queued);
    }
  }

  /** Apply a write the outbox kept, to GitHub only (the cache took it when it was queued). */
  async apply(project: Project, w: QueuedWrite): Promise<void> {
    if (w.kind === "setStatus") await this.inner.setStatus(project, w.card, w.status);
    else if (w.kind === "updateCard") await this.inner.updateCard(project, w.card);
    else await this.inner.comment(project, w.card, w.body);
    this.on.changed(project);
  }

  commentPullRequest(project: Project, card: Card, pr: number, body: string): Promise<void> {
    return this.inner.commentPullRequest(project, card, pr, body);
  }

  openPullRequest(
    project: Project,
    card: Card,
    branch: string,
    base: string,
    title: string,
    body: string,
  ): Promise<{ number: number; url: string }> {
    return this.inner.openPullRequest(project, card, branch, base, title, body);
  }

  pullRequestState(project: Project, card: Card, pr: number): Promise<PullRequestState> {
    return this.inner.pullRequestState(project, card, pr);
  }

  async reopenPullRequest(project: Project, card: Card, pr: number): Promise<boolean> {
    const reopened = await this.inner.reopenPullRequest(project, card, pr);
    if (reopened) this.on.changed(project);
    return reopened;
  }

  async checks(project: Project, card: Card, branch: string): Promise<CheckState> {
    const state = await this.inner.checks(project, card, branch);
    if (state !== "pending" && state !== "none") this.on.checked(project, card, state);
    return state;
  }

  rerunChecks(project: Project, card: Card, branch: string): Promise<void> {
    return this.inner.rerunChecks(project, card, branch);
  }

  checkRuns(project: Project, card: Card, branch: string): Promise<CheckRun[] | null> {
    return this.inner.checkRuns(project, card, branch);
  }

  checkLog(project: Project, card: Card, runId: number): Promise<string> {
    return this.inner.checkLog(project, card, runId);
  }

  rerunCheckRuns(project: Project, card: Card, runIds: number[]): Promise<void> {
    return this.inner.rerunCheckRuns(project, card, runIds);
  }

  async merge(project: Project, card: Card, pr: number, title: string): Promise<void> {
    await this.inner.merge(project, card, pr, title);
    this.on.changed(project);
  }

  async closePullRequests(project: Project, card: Card, comment: string): Promise<number[]> {
    const closed = await this.inner.closePullRequests(project, card, comment);
    if (closed.length > 0) this.on.changed(project);
    return closed;
  }
}
