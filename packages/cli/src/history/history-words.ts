import { countWithNoun, oneLine, type StoredEvent } from "@boros/application";
import type { Actor, ChangeEvent, Clashing, Feedback, Finding, Judges, Place } from "@boros/kernel";
import { SHORT_COMMIT_CHARS } from "../constants.ts";

/** The words that several kinds of lines of the history are made of. */

/** Who is behind an event: boros when it acted for itself, or the name of whoever asked. */
export function whoOf(actor: Actor): string {
  return actor.kind === "system" ? "boros itself" : actor.id;
}

export function earlierRunShown(earlierRun: Place | undefined): string {
  return earlierRun === undefined ? "" : `, stands on an earlier run at ${earlierRun.address}`;
}

export function shortCommitShown(commit: string): string {
  return commit.slice(0, SHORT_COMMIT_CHARS);
}

type StreamMerged = Extract<ChangeEvent, { type: "StreamMerged" }>;

export function describeStreamsEnteredWith({ enteredWith, trunkMovedTo }: StreamMerged): string {
  const others = enteredWith === undefined ? "" : `, entered with ${enteredWith.join(", ")}`;
  return trunkMovedTo === undefined
    ? others
    : `${others}; the trunk moved to ${shortCommitShown(trunkMovedTo)}`;
}

type ReviewPassed = Extract<ChangeEvent, { type: "ReviewPassed" }>;

export function describeChangeRead(changeRead: ReviewPassed["changeRead"]): string {
  if (changeRead === undefined) return "";
  if (changeRead.kind === "whole") return ", of the whole change";
  if (changeRead.kind === "joined_places") return ", of the joined places";
  return `, of what changed since the approved commit ${shortCommitShown(changeRead.approved)}`;
}

export function describeProblemFound(finding: Finding): string {
  const where = finding.line === undefined ? finding.path : `${finding.path}:${finding.line}`;
  return `${where} ${oneLine(finding.problem)}`;
}

export function judgesShown(judges: Judges): string {
  const parts = [];
  if (judges.checks.length > 0) parts.push(`checks ${judges.checks.join(", ")}`);
  if (judges.tests.length > 0) parts.push(`tests ${judges.tests.join(", ")}`);
  return parts.join("; ");
}

export const FAILURE_IN_WORDS: Readonly<Record<Feedback["kind"], string>> = {
  run_failed: "a run that gave up",
  past_limit: "a run that passed its time limit",
  out_of_reach: "a run whose only work left was out of its reach",
  gate_failed: "a gate that refused",
  review_rejected: "a review that found problems",
  conflict: "a trunk that took the same lines",
  broken_after_rebase: "a trunk that moved under the work and broke it",
  change_refused: "a whole change that its checks refused",
  asked_by_analyst: "its analyst asked for it",
};

type KindOfWork = Extract<StoredEvent["body"], { type: "ProcessesEnded" | "WorkStartLost" }>["work"];

export const WORK_IN_WORDS: Readonly<Record<KindOfWork, string>> = {
  run: "the run",
  gates: "the round of gates",
};

export function describeClashingFiles(clashing: Clashing | undefined): string {
  if (clashing === undefined) return "";
  const files = ` in ${countWithNoun(clashing.count, "file")}`;
  const [first] = clashing.paths;
  if (first === undefined) return files;
  return `${files}, ${clashing.count === 1 ? "" : "the first "}${oneLine(first)}`;
}

export function describeFailureBeforeRetry(feedback: Feedback): string {
  const failure = FAILURE_IN_WORDS[feedback.kind];
  switch (feedback.kind) {
    case "conflict":
      return `${failure}${describeClashingFiles(feedback.clashing)}`;
    default:
      return failure;
  }
}
