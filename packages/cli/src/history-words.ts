import type { Actor } from "@boros/kernel";
import { SHORT_COMMIT_CHARS } from "./constants.ts";

/** The words that several kinds of lines of the history are made of. */

/** Free text as one line: every run of white space, line breaks included, becomes one space. */
export function oneLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/** Who is behind an event: boros when it acted for itself, or the name of whoever asked. */
export function whoOf(actor: Actor): string {
  return actor.kind === "system" ? "boros itself" : actor.id;
}

export function shortCommitShown(commit: string): string {
  return commit.slice(0, SHORT_COMMIT_CHARS);
}
