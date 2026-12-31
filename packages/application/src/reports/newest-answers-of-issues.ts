import type { CommitId, Instant } from "@boros/kernel";
import type { IssueRead, IssuesReading } from "./issue-answer.ts";
import type { Look } from "./look.ts";

export type AnswerOfIssue = IssueRead & { readonly commit: CommitId; readonly readAt: Instant };
export type AnswersOfIssues = ReadonlyMap<number, AnswerOfIssue>;

function applyReadingToAnswers(
  answers: Map<number, AnswerOfIssue>,
  reading: IssuesReading,
  recordedAt: Instant,
): void {
  if (reading.kind === "read") {
    const { commit } = reading;
    for (const read of reading.issues) answers.set(read.number, { ...read, commit, readAt: recordedAt });
  }
  if (reading.kind === "unchanged") {
    for (const { number, changedAt } of reading.issues) {
      const last = answers.get(number);
      if (last !== undefined) answers.set(number, { ...last, changedAt });
    }
  }
  if (reading.kind === "closed") {
    for (const { number } of reading.issues) answers.delete(number);
  }
}

export function listNewestAnswersOfIssues(looks: readonly Look[]): AnswersOfIssues {
  const answers = new Map<number, AnswerOfIssue>();
  for (const { issues, recordedAt } of looks) {
    if (issues !== undefined) applyReadingToAnswers(answers, issues, recordedAt);
  }
  return answers;
}
