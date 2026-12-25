import { oneLine } from "@boros/application";
import type { Actor, Finding } from "@boros/kernel";
import { SHORT_COMMIT_CHARS } from "./constants.ts";

/** The words that several kinds of lines of the history are made of. */

/** Who is behind an event: boros when it acted for itself, or the name of whoever asked. */
export function whoOf(actor: Actor): string {
  return actor.kind === "system" ? "boros itself" : actor.id;
}

export function shortCommitShown(commit: string): string {
  return commit.slice(0, SHORT_COMMIT_CHARS);
}

export function findingShown(finding: Finding): string {
  const where = finding.line === undefined ? finding.path : `${finding.path}:${finding.line}`;
  return `${where} ${oneLine(finding.problem)}`;
}
