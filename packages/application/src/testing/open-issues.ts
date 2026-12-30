import { InstantSchema } from "@boros/kernel";
import type { ProjectConfig } from "../project/project.ts";
import {
  type CommentOfIssue,
  type OpenIssue,
  type OpenIssues,
  type OpenIssuesListed,
  START_OF_MARK_OF_BOROS,
} from "../service/open-issues.ts";

export type WordsOfIssue = Partial<Pick<OpenIssue, "title" | "text" | "labels" | "page">>;

type IssueWritten = OpenIssue & { readonly by: string; readonly comments: readonly CommentOfIssue[] };

export class FakeOpenIssues implements OpenIssues {
  private readonly written = new Map<string, readonly IssueWritten[]>();
  private changes = 0;
  readonly commentsAskedOf: number[] = [];
  timesListed = 0;
  mostListed = Number.POSITIVE_INFINITY;
  onList: () => void = () => {};
  onComments: (issue: number) => void = () => {};

  private nextChange(): OpenIssue["changedAt"] {
    this.changes += 1;
    return InstantSchema.parse(this.changes);
  }

  private issuesOf({ issues }: ProjectConfig): readonly IssueWritten[] {
    return this.written.get(issues?.repository ?? "") ?? [];
  }

  private keep({ issues }: ProjectConfig, written: readonly IssueWritten[]): void {
    this.written.set(issues?.repository ?? "", written);
  }

  open(project: ProjectConfig, { by = "ana", ...words }: WordsOfIssue & { by?: string } = {}): number {
    const written = this.issuesOf(project);
    const number = (written.at(-1)?.number ?? 0) + 1;
    const issue = { number, title: `Issue ${number}`, text: "", labels: [], changedAt: this.nextChange() };
    this.keep(project, [...written, { ...issue, ...words, by, comments: [] }]);
    return number;
  }

  private rewrite(project: ProjectConfig, issue: number, how: (was: IssueWritten) => IssueWritten): void {
    const changedAt = this.nextChange();
    this.keep(
      project,
      this.issuesOf(project).map((was) => (was.number === issue ? { ...how(was), changedAt } : was)),
    );
  }

  change(project: ProjectConfig, issue: number, words: WordsOfIssue): void {
    this.rewrite(project, issue, (was) => ({ ...was, ...words }));
  }

  comment(project: ProjectConfig, issue: number, by: string, text: string): void {
    const written = { by, writtenAt: this.nextChange(), text };
    this.rewrite(project, issue, (was) => ({ ...was, comments: [...was.comments, written] }));
  }

  close(project: ProjectConfig, issue: number): void {
    const left = this.issuesOf(project).filter(({ number }) => number !== issue);
    this.keep(project, left);
  }

  async listOpenIssues(project: ProjectConfig): Promise<OpenIssuesListed> {
    this.timesListed += 1;
    this.onList();
    const written = this.issuesOf(project);
    const issues = written
      .slice(0, this.mostListed)
      .filter(({ by }) => project.issues?.authors.includes(by))
      .map(({ by: _by, comments: _comments, ...issue }): OpenIssue => issue);
    return { issues, isWhole: written.length < this.mostListed };
  }

  async listCommentsOfIssue(project: ProjectConfig, issue: number): Promise<readonly CommentOfIssue[]> {
    this.commentsAskedOf.push(issue);
    this.onComments(issue);
    const comments = this.issuesOf(project).find(({ number }) => number === issue)?.comments ?? [];
    return comments.filter(
      ({ by, text }) => project.issues?.authors.includes(by) && !text.includes(START_OF_MARK_OF_BOROS),
    );
  }
}
