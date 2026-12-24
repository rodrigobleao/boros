import { counted } from "./format.ts";

/** A folder of a run or of a round of gates that a removal took, and after how many days it did. */
export type RemovedFolder = { readonly folder: string; readonly afterDays: number };

/**
 * What is known of what the runs and the gates of a stream left on the disk, as its history tells
 * it: the folders that removals took, each with the days of its removal. The log names those folders
 * in the reasons of what failed. Every other folder is kept.
 */
export type EvidenceShown = readonly RemovedFolder[];

export const EVIDENCE_KEPT: EvidenceShown = [];

/** What may follow a name of a folder within the same name: an id is made of these. */
const NAME_CHARACTER = /^[A-Za-z0-9_-]$/;

/** Whether a line names a folder or something in it: run-1 is not named by run-10. */
function names(line: string, folder: string): boolean {
  return line
    .split(folder)
    .slice(1)
    .some((after) => !NAME_CHARACTER.test(after.charAt(0)));
}

/**
 * A line of the history, and after it, when it names a folder that a removal took, or something in
 * one, that what it points at is gone and after how many days.
 */
export function withEvidence(line: string, evidence: EvidenceShown): string {
  const removed = evidence.find(({ folder }) => names(line, folder));
  if (removed === undefined) return line;
  return `${line}  (the evidence was removed after ${counted(removed.afterDays, "day")})`;
}
