import type { CommitId, Instant } from "@boros/kernel";
import type { IssueRead } from "./issue-answer.ts";
import type { Look } from "./look.ts";

export type AnswerOfIssue = IssueRead & { readonly commit: CommitId; readonly readAt: Instant };
export type AnswersOfIssues = ReadonlyMap<number, AnswerOfIssue>;

export function listNewestAnswersOfIssues(looks: readonly Look[]): AnswersOfIssues {
  const answers = new Map<number, AnswerOfIssue>();
  for (const { issues, recordedAt } of looks) {
    if (issues?.kind === "read") {
      const { commit } = issues;
      for (const read of issues.issues) answers.set(read.number, { ...read, commit, readAt: recordedAt });
    }
    if (issues?.kind === "unchanged") {
      for (const { number, changedAt } of issues.issues) {
        const last = answers.get(number);
        if (last !== undefined) answers.set(number, { ...last, changedAt });
      }
    }
  }
  return answers;
}
