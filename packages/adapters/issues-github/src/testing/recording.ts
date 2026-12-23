import type { ChangeRecord, ProjectConfig } from "@boros/application";
import { CommandIdSchema, CommitIdSchema, StreamIdSchema } from "@boros/kernel";
import { GitHubPullRequests } from "../pull-requests.ts";
import { REPOSITORY, type Stage, shopWith } from "./shop.ts";

/** Where the pull requests of the shop are, and the branch of the remote that holds what the stream `books` offers. */
export const PULLS = `/repos/${REPOSITORY}/pulls`;
export const BRANCH = "boros/checks/books";

/** The commit that the branch holds, and one that it holds later. */
export const COMMIT = CommitIdSchema.parse("a".repeat(40));
export const LATER = CommitIdSchema.parse("b".repeat(40));

/** The record of the stream `books`, with what a test says otherwise. */
export function recordOf(more: Partial<ChangeRecord> = {}): ChangeRecord {
  return {
    stream: StreamIdSchema.parse("books"),
    commit: COMMIT,
    head: BRANCH,
    base: "main",
    title: "Sell books",
    body: "What was asked:\n\n    Sell books",
    openedBy: CommandIdSchema.parse("submit-books"),
    ...more,
  };
}

/** A shop that asks for pull requests, whose remote holds the commit of the stream, and the adapter. */
export function recording(
  { github, helper }: Stage,
  more: object = {},
): { project: ProjectConfig; records: GitHubPullRequests } {
  github.pulls.put(REPOSITORY, BRANCH, COMMIT);
  const project = shopWith(helper.program, { pullRequests: { repository: REPOSITORY }, ...more });
  return { project, records: new GitHubPullRequests({ api: github.url, timeoutMs: 300 }) };
}
