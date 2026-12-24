import { sep } from "node:path";
import { counted } from "./format.ts";

/**
 * What is known of what the runs and the gates of a stream left on the disk, as its history tells
 * it: kept, or removed after the days that the record of the removal holds, with the folders of the
 * stream that held it. The log names those folders in the reasons of what failed.
 */
export type EvidenceShown =
  | { readonly status: "kept" }
  | { readonly status: "removed"; readonly afterDays: number; readonly folders: readonly string[] };

export const EVIDENCE_KEPT: EvidenceShown = { status: "kept" };

/**
 * A line of the history, and after it, when it names a folder under one of the stream's that was
 * removed, that what it points at is gone and after how many days. A folder is named whole: one of
 * another stream whose name begins with the same letters is not this stream's.
 */
export function withEvidence(line: string, evidence: EvidenceShown): string {
  if (evidence.status === "kept") return line;
  if (!evidence.folders.some((folder) => line.includes(`${folder}${sep}`))) return line;
  return `${line}  (the evidence was removed after ${counted(evidence.afterDays, "day")})`;
}
