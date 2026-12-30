import type { Instant } from "@boros/kernel";
import type { ProjectConfig } from "../project/project.ts";

export type OpenIssue = {
  readonly number: number;
  readonly title: string;
  readonly text: string;
  readonly labels: readonly string[];
  readonly page?: string | undefined;
  readonly openedAt: Instant;
  readonly changedAt: Instant;
  readonly mayBeBlocked: boolean;
};

export const START_OF_MARK_OF_BOROS = "<!-- boros:";

export type CommentOfIssue = { readonly by: string; readonly writtenAt: Instant; readonly text: string };

export type BlockOfIssue = {
  readonly number: number;
  readonly elsewhere?: string | undefined;
  readonly status: "open" | "closed" | "closed_as_not_planned";
};

export type OpenIssuesListed = {
  readonly issues: readonly OpenIssue[];
  readonly isWhole: boolean;
};

export interface OpenIssues {
  listOpenIssues(project: ProjectConfig): Promise<OpenIssuesListed>;
  listBlocksOfIssue(project: ProjectConfig, issue: number): Promise<readonly BlockOfIssue[]>;
  listCommentsOfIssue(project: ProjectConfig, issue: number): Promise<readonly CommentOfIssue[]>;
}
