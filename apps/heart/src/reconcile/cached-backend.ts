import type { Card, CardStatus, Project } from "@boros/shared";
import type { CardChanges, CardsBackend, CheckState, PullRequestState } from "../core/backend";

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
    await this.inner.setStatus(project, card, status);
    this.on.status(project, card, status);
    this.on.changed(project);
  }

  async updateCard(project: Project, card: Card): Promise<void> {
    await this.inner.updateCard(project, card);
    this.on.card(project, card);
    this.on.changed(project);
  }

  comment(project: Project, card: Card, body: string): Promise<void> {
    return this.inner.comment(project, card, body);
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
