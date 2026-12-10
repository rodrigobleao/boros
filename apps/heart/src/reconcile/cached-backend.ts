import { isDeepStrictEqual } from "node:util";
import { Card, CardStatus, type Project } from "@boros/shared";
import { z } from "zod";
import type { CardChanges, CardsBackend, CheckRun, CheckState, PullRequestState } from "../core/backend";

/** A card write that waits in the outbox while boros is offline (FIX-77), applied in order when it is back. */
export const QueuedWrite = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("setStatus"), project: z.string(), card: Card, status: CardStatus }),
  z.object({ kind: z.literal("updateCard"), project: z.string(), card: Card, base: Card.optional() }),
  z.object({ kind: z.literal("comment"), project: z.string(), card: Card, body: z.string() }),
]);
export type QueuedWrite = z.infer<typeof QueuedWrite>;

/** The lists of a card both sides may add to and remove from at once. */
const SET_FIELDS = new Set(["writeScope", "dependsOn", "consumes", "produces", "skills"]);

/**
 * Three-way merge of a card: `base` is the version `ours` started from, `theirs` what GitHub holds now. A field one
 * side changed takes that side's value (or goes, when that side removed it). A field both changed takes ours, except
 * the lists in SET_FIELDS, where our additions and removals are applied to theirs.
 */
export function mergeCard(base: Card, ours: Card, theirs: Card): Card {
  const [b, o, t] = [base, ours, theirs] as Record<string, unknown>[];
  const merged: Record<string, unknown> = {};
  for (const key of new Set([...Object.keys(ours), ...Object.keys(theirs)])) {
    let value = o?.[key];
    if (isDeepStrictEqual(value, b?.[key])) value = t?.[key];
    else if (SET_FIELDS.has(key) && !isDeepStrictEqual(t?.[key], b?.[key])) {
      const [was, mine, now] = [b?.[key], value, t?.[key]] as string[][];
      const removed = new Set(was?.filter((x) => !mine?.includes(x)));
      const added = mine?.filter((x) => !was?.includes(x)) ?? [];
      value = [...new Set([...(now ?? []).filter((x) => !removed.has(x)), ...added])];
    }
    if (value !== undefined) merged[key] = value;
  }
  // Which issue holds the card is not an edit: a copy without it never drops it.
  const issue = ours.issue ?? theirs.issue;
  if (issue) merged.issue = issue;
  return merged as Card;
}

/** Where each card's base version is kept: what GitHub held when boros's copies of the card were made. */
export interface BaseStore {
  get(project: string, id: string): Card | null;
  set(project: string, id: string, card: Card): void;
  delete(project: string, id: string): void;
}

function memoryBases(): BaseStore {
  const cards = new Map<string, string>();
  return {
    get: (p, id) => {
      const json = cards.get(`${p}/${id}`);
      return json ? (JSON.parse(json) as Card) : null;
    },
    set: (p, id, card) => void cards.set(`${p}/${id}`, JSON.stringify(card)),
    delete: (p, id) => void cards.delete(`${p}/${id}`),
  };
}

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
  private bases = memoryBases();
  /** Each card as GitHub last listed it, or as boros last wrote it. */
  private readonly latest = new Map<string, Card>();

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

  /** Keep the base versions in `store`, so a restart still knows what boros's copies started from. */
  keepBases(store: BaseStore): void {
    this.bases = store;
  }

  /**
   * GitHub listed a card. It becomes the card's base, unless a run holds the card (`held`): that run may still write
   * a copy made before this listing, so the older base stays until boros next writes the card.
   */
  seen(project: Project, card: Card, { held }: { held: boolean }): void {
    this.latest.set(`${project.slug}/${card.id}`, structuredClone(card));
    if (!held || !this.bases.get(project.slug, card.id)) this.bases.set(project.slug, card.id, card);
  }

  /** A card gone from GitHub. */
  forget(project: Project, id: string): void {
    this.latest.delete(`${project.slug}/${id}`);
    this.bases.delete(project.slug, id);
  }

  private wrote(project: Project, card: Card): void {
    this.latest.set(`${project.slug}/${card.id}`, structuredClone(card));
    this.bases.set(project.slug, card.id, card);
  }

  async createCard(project: Project, card: Card): Promise<Card> {
    const created = await this.inner.createCard(project, card);
    this.wrote(project, created);
    this.on.card(project, created);
    this.on.changed(project);
    return created;
  }

  async setStatus(project: Project, card: Card, status: CardStatus): Promise<void> {
    // A status write rewrites other board fields too: they come from GitHub's latest card, not an older copy.
    const key = `${project.slug}/${card.id}`;
    const current = this.latest.get(key) ?? card;
    await this.write({ kind: "setStatus", project: project.slug, card: current, status }, () =>
      this.inner.setStatus(project, current, status),
    );
    const base = this.bases.get(project.slug, card.id);
    if (base) this.bases.set(project.slug, card.id, { ...base, status });
    const latest = this.latest.get(key);
    if (latest) this.latest.set(key, { ...latest, status });
    this.on.status(project, card, status);
    this.on.changed(project);
  }

  /**
   * Rewrite a card on GitHub without losing what was edited there (FIX-177): `card` is merged with GitHub's version
   * over the card's base, and `card` itself is brought up to date with what was written, for whoever holds it.
   */
  async updateCard(project: Project, card: Card): Promise<void> {
    const base = this.bases.get(project.slug, card.id) ?? undefined;
    let written = structuredClone(card);
    await this.write({ kind: "updateCard", project: project.slug, card: written, base }, async () => {
      written = await this.rewrite(project, card, base);
    });
    for (const key of Object.keys(card)) if (!(key in written)) delete card[key as keyof Card];
    Object.assign(card, written);
    this.wrote(project, card);
    this.on.card(project, card);
    this.on.changed(project);
  }

  /** Write a card's changes since `base` onto GitHub's version of it; without a base, the card as it is. */
  private async rewrite(project: Project, card: Card, base: Card | undefined): Promise<Card> {
    const theirs = base && (await this.inner.listCards(project)).find((c) => c.id === card.id);
    const merged = base && theirs ? mergeCard(base, card, theirs) : structuredClone(card);
    await this.inner.updateCard(project, merged);
    return merged;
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
    else if (w.kind === "updateCard") this.wrote(project, await this.rewrite(project, w.card, w.base));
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
