import {
  type QueueStop,
  type WaitingForOwner,
  type WaitingInProject,
  writeInstantAsDate,
} from "@boros/application";
import { shortCommitShown } from "../history/history-words.ts";
import { describeStoppedQueueForStatus, joinVisibleLines } from "./why-queue-stopped.ts";

type WaitWithNoLineOfItsOwn = Exclude<WaitingForOwner, { readonly kind: "queue_stopped" }>;
type ParkedWait = Extract<WaitingForOwner, { readonly kind: "parked" }>;

function describeWayOutOfPark({ stream, reason }: ParkedWait): string {
  const cancel = `boros cancel ${stream}`;
  return reason === "after_ended"
    ? `the stream that it comes after was cancelled or cannot be read: ask for that one again with replaces, or drop this one with ${cancel}`
    : `take it up again with boros resume ${stream}, or drop it with ${cancel}`;
}

function describeWait(waiting: WaitWithNoLineOfItsOwn, project: WaitingInProject["project"]): string {
  const since = `since ${writeInstantAsDate(waiting.since)}`;
  switch (waiting.kind) {
    case "authorization": {
      const { stream, commit } = waiting;
      return `the change of the stream ${stream} at ${shortCommitShown(commit)}, above what its request lets in, ${since}: let it in with boros authorize ${stream}, or drop it with boros cancel ${stream}`;
    }
    case "parked":
      return `the stream ${waiting.stream}, parked as ${waiting.reason} ${since}: ${describeWayOutOfPark(waiting)}`;
    case "decision": {
      const { number, page } = waiting.issue;
      const where = page === undefined ? "" : ` at ${joinVisibleLines(page)}`;
      return `the issue #${number} of the project ${project}, which needs a decision ${since}: read the question with boros issues ${number}, and answer it in the issue${where}`;
    }
    case "update_refused":
      return `the commit ${shortCommitShown(waiting.commit)} of the project ${project}, a new version of boros that was refused ${since}: boros summary says why, and a newer commit of the trunk is tried by itself`;
  }
}

export function listLinesOfStoppedQueues(
  projects: readonly WaitingInProject[],
  stops: readonly QueueStop[],
): string[] {
  const waiting = new Set(
    projects.flatMap((project) =>
      project.waiting.flatMap(({ kind, key }) => (kind === "queue_stopped" ? [key] : [])),
    ),
  );
  return stops.filter(({ id }) => waiting.has(id)).map(describeStoppedQueueForStatus);
}

export function listLinesOfOtherWaits(projects: readonly WaitingInProject[]): string[] {
  return projects.flatMap(({ project, waiting }) =>
    waiting.flatMap((each) =>
      each.kind === "queue_stopped" ? [] : [`waiting for you: ${describeWait(each, project)}`],
    ),
  );
}
