import type { Card, CardStatus, Project } from "@boros/shared";
import type { GitHub } from "../github/github";

/** Where cards, pull requests and merges live. GitHub in production; in memory for tests and demos. */
export interface CardsBackend {
  listCards(project: Project): Promise<Card[]>;
  createCard(project: Project, card: Card): Promise<Card>;
  setStatus(project: Project, card: Card, status: CardStatus): Promise<void>;
  /** Rewrite a card's issue (title, body, labels) from the card. */
  updateCard(project: Project, card: Card): Promise<void>;
  comment(project: Project, card: Card, body: string): Promise<void>;
  openPullRequest(
    project: Project,
    card: Card,
    branch: string,
    base: string,
    title: string,
    body: string,
  ): Promise<{ number: number; url: string }>;
  checks(project: Project, card: Card, branch: string): Promise<"success" | "pending" | "failure" | "none">;
  merge(project: Project, card: Card, pr: number, title: string): Promise<void>;
  /** Close the open pull requests of a card's branch, with a comment. Returns their numbers; branches are kept. */
  closePullRequests(project: Project, card: Card, comment: string): Promise<number[]>;
}

/** A branch of this card: `<type>/<ID>-<slug>`, `fix/RESCUE-1-rescue`, `chore/ADOPT-1-catalog`. */
export function isCardBranch(branch: string, cardId: string): boolean {
  return new RegExp(`^[^/]+/${cardId.replace(/[^A-Za-z0-9-]/g, "")}-`).test(branch);
}

function repoOf(project: Project, card: Card): string {
  const repo = project.repos.find((r) => r.name === card.repo);
  if (!repo) throw new Error(`card ${card.id} targets unknown repo "${card.repo}"`);
  return repo.github;
}

export class GitHubBackend implements CardsBackend {
  constructor(private readonly gh: () => Promise<GitHub>) {}

  async listCards(project: Project): Promise<Card[]> {
    const gh = await this.gh();
    const all = await Promise.all(project.repos.map((r) => gh.listCards(r.github)));
    return all.flat().filter((c) => c.project === project.slug);
  }

  async createCard(project: Project, card: Card): Promise<Card> {
    const issue = await (await this.gh()).createCard(repoOf(project, card), card);
    return { ...card, issue };
  }

  async setStatus(project: Project, card: Card, status: CardStatus): Promise<void> {
    await (await this.gh()).setStatus(repoOf(project, card), card, status);
  }

  async updateCard(project: Project, card: Card): Promise<void> {
    await (await this.gh()).updateCard(repoOf(project, card), card);
  }

  async comment(project: Project, card: Card, body: string): Promise<void> {
    if (card.issue) await (await this.gh()).comment(repoOf(project, card), card.issue.number, body);
  }

  async openPullRequest(
    project: Project,
    card: Card,
    branch: string,
    base: string,
    title: string,
    body: string,
  ) {
    return (await this.gh()).openPullRequest(repoOf(project, card), branch, base, title, body);
  }

  async checks(project: Project, card: Card, branch: string) {
    return (await this.gh()).checks(repoOf(project, card), branch);
  }

  async merge(project: Project, card: Card, pr: number, title: string): Promise<void> {
    await (await this.gh()).squashMerge(repoOf(project, card), pr, title);
  }

  async closePullRequests(project: Project, card: Card, comment: string): Promise<number[]> {
    return (await this.gh()).closePullRequests(
      repoOf(project, card),
      (b) => isCardBranch(b, card.id),
      comment,
    );
  }
}

/** In-memory backend: used by the test suite and the offline demo. */
export class MemoryBackend implements CardsBackend {
  cards = new Map<string, Card>();
  prs: Array<{ card: string; branch: string; number: number; merged: boolean; closed?: boolean }> = [];
  comments: Array<{ card: string; body: string }> = [];

  private key(project: string, id: string) {
    return `${project}/${id}`;
  }

  async listCards(project: Project): Promise<Card[]> {
    return [...this.cards.values()].filter((c) => c.project === project.slug);
  }

  async createCard(_project: Project, card: Card): Promise<Card> {
    const withIssue = { ...card, issue: { number: this.cards.size + 1, url: `memory://${card.id}` } };
    this.cards.set(this.key(card.project, card.id), withIssue);
    return withIssue;
  }

  async setStatus(_project: Project, card: Card, status: CardStatus): Promise<void> {
    const k = this.key(card.project, card.id);
    const current = this.cards.get(k) ?? card;
    this.cards.set(k, { ...current, status });
  }

  async updateCard(_project: Project, card: Card): Promise<void> {
    const k = this.key(card.project, card.id);
    const current = this.cards.get(k);
    if (!current) throw new Error(`no card ${card.id}`);
    this.cards.set(k, { ...card, issue: current.issue });
  }

  async comment(_project: Project, card: Card, body: string): Promise<void> {
    this.comments.push({ card: card.id, body });
  }

  async openPullRequest(_project: Project, card: Card, branch: string) {
    const number = this.prs.length + 1;
    this.prs.push({ card: card.id, branch, number, merged: false });
    return { number, url: `memory://pr/${number}` };
  }

  async checks() {
    return "none" as const;
  }

  async merge(_project: Project, _card: Card, pr: number): Promise<void> {
    const p = this.prs.find((x) => x.number === pr);
    if (p) p.merged = true;
  }

  async closePullRequests(_project: Project, card: Card): Promise<number[]> {
    const open = this.prs.filter((p) => !p.merged && !p.closed && isCardBranch(p.branch, card.id));
    for (const p of open) p.closed = true;
    return open.map((p) => p.number);
  }
}
