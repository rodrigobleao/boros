import type { Feedback, Finding } from "@boros/kernel";

export function listFindingsWithEvidence(findings: readonly Finding[]): string {
  return findings
    .map((finding, index) => {
      const where = finding.line === undefined ? finding.path : `${finding.path}:${finding.line}`;
      return `${index + 1}. ${where}: ${finding.problem}\n   What shows it: ${finding.evidence}`;
    })
    .join("\n");
}

// why: the review that comes next checks what this one found and looks no further, so a mistake left elsewhere enters the trunk unseen; held by "goes back with what the review found, is fixed in the same workspace and session, and is read again"
export const FIX_EACH =
  "Fix each one, in every place where the same mistake appears and not only where it was shown, or say in your report why it is not a problem.";

const ANSWERING_A_REVIEW =
  "The earlier run was answering a review of the work in this folder, which found these problems:";
const SOME_ANSWERED =
  "That run may have answered some of them and not others, so check each one against what is here.";

export function findingsOwedTold(owed: readonly Finding[], feedback: Feedback | undefined): string {
  if (owed.length === 0 || feedback?.kind === "review_rejected") return "";
  return [ANSWERING_A_REVIEW, listFindingsWithEvidence(owed), SOME_ANSWERED, FIX_EACH].join("\n");
}
