import type { Instant } from "@boros/kernel";
import type { ProjectConfig } from "../project/project.ts";

export type OpenIssue = {
  readonly number: number;
  readonly title: string;
  readonly text: string;
  readonly labels: readonly string[];
  readonly page?: string | undefined;
  readonly changedAt: Instant;
};

export const START_OF_MARK_OF_BOROS = "<!-- boros:";

export type CommentOfIssue = { readonly by: string; readonly writtenAt: Instant; readonly text: string };

export type OpenIssuesListed = {
  readonly issues: readonly OpenIssue[];
  readonly isWhole: boolean;
};

export interface OpenIssues {
  listOpenIssues(project: ProjectConfig): Promise<OpenIssuesListed>;
  listCommentsOfIssue(project: ProjectConfig, issue: number): Promise<readonly CommentOfIssue[]>;
}
