import type { Card } from "@boros/shared";
import { cardToIssue } from "../github/cards";
import type { GitHub } from "../github/github";

/** A GitHub issue of a repository (`owner/repo`). */
export interface IssueRef {
  repo: string;
  number: number;
  url: string;
}

/**
 * Where incidents keep their one issue each (HEART-158). The issue is a plain issue until the incident needs a fix:
 * then `becomeCard` writes the card's block onto that same issue, so the fix card is the incident's issue and no
 * second issue is ever created for the problem.
 */
export interface IncidentIssues {
  open(repo: string, title: string, body: string): Promise<IssueRef>;
  comment(issue: IssueRef, body: string): Promise<void>;
  close(issue: IssueRef): Promise<void>;
  /** Write `card` (its block, title and sections) onto the issue; the card's board fields are the backend's to write. */
  becomeCard(issue: IssueRef, card: Card): Promise<void>;
}

/** The GitHub calls the incident issues need. */
export type IssueClient = Pick<GitHub, "issues" | "comment">;

/** Incident issues on GitHub, through the heart's client (its queue and outbox). */
export function githubIncidentIssues(gh: () => Promise<IssueClient>): IncidentIssues {
  return {
    async open(repo, title, body) {
      const created = await (await gh()).issues.createIssue(repo, {
        title,
        body,
        labels: [],
        milestone: null,
        type: null,
      });
      return { repo, number: created.number, url: created.url };
    },
    async comment(issue, body) {
      await (await gh()).comment(issue.repo, issue.number, body);
    },
    async close(issue) {
      await (await gh()).issues.updateIssue(issue.repo, issue.number, {
        state: "closed",
        stateReason: "completed",
      });
    },
    async becomeCard(issue, card) {
      // The native form: the board fields come from the backend's updateCard, which then finds the card on this issue.
      const written = cardToIssue(
        { ...card, issue: { number: issue.number, url: issue.url } },
        {
          kind: "native",
          unresolvedDeps: card.dependsOn,
        },
      );
      await (await gh()).issues.updateIssue(issue.repo, issue.number, {
        title: written.title,
        body: written.body,
        state: "open",
      });
    },
  };
}

/** Incident issues in memory, for tests and demos: every issue with its comments, and the cards they became. */
export class MemoryIncidentIssues implements IncidentIssues {
  readonly issues: Array<IssueRef & { title: string; body: string; closed: boolean; comments: string[] }> =
    [];
  readonly cards: Array<{ issue: IssueRef; card: Card }> = [];

  constructor(private readonly onCard: (issue: IssueRef, card: Card) => void = () => {}) {}

  async open(repo: string, title: string, body: string): Promise<IssueRef> {
    const number = this.issues.filter((i) => i.repo === repo).length + 1;
    const ref = { repo, number, url: `https://github.com/${repo}/issues/${number}` };
    this.issues.push({ ...ref, title, body, closed: false, comments: [] });
    return ref;
  }

  async comment(issue: IssueRef, body: string): Promise<void> {
    this.find(issue).comments.push(body);
  }

  async close(issue: IssueRef): Promise<void> {
    this.find(issue).closed = true;
  }

  async becomeCard(issue: IssueRef, card: Card): Promise<void> {
    const found = this.find(issue);
    found.title = card.title;
    found.closed = false;
    this.cards.push({ issue, card });
    this.onCard(issue, card);
  }

  private find(issue: IssueRef) {
    const found = this.issues.find((i) => i.repo === issue.repo && i.number === issue.number);
    if (!found) throw new Error(`no issue ${issue.repo}#${issue.number}`);
    return found;
  }
}
