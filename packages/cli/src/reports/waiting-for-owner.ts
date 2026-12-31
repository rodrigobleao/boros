import {
  type QueueStop,
  type WaitingForOwner,
  type WaitingInProject,
  type WorkSummary,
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

type WordsOfPlace = { readonly ofProject: string; readonly whereRefusalIsTold: string };

const describeSince = ({ since }: WaitingForOwner): string => `since ${writeInstantAsDate(since)}`;

function describeWait(
  waiting: WaitWithNoLineOfItsOwn,
  { ofProject, whereRefusalIsTold }: WordsOfPlace,
): string {
  const since = describeSince(waiting);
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
      return `the issue #${number}${ofProject}, which needs a decision ${since}: read the question with boros issues ${number}, and answer it in the issue${where}`;
    }
    case "update_refused":
      return `the commit ${shortCommitShown(waiting.commit)}${ofProject}, a new version of boros that was refused ${since}: ${whereRefusalIsTold}, and a newer commit of the trunk is tried by itself`;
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
  return projects.flatMap(({ project, waiting }) => {
    const words = { ofProject: ` of the project ${project}`, whereRefusalIsTold: "boros summary says why" };
    return waiting.flatMap((each) =>
      each.kind === "queue_stopped" ? [] : [`waiting for you: ${describeWait(each, words)}`],
    );
  });
}

const WORDS_IN_SUMMARY: WordsOfPlace = {
  ofProject: "",
  whereRefusalIsTold: "boros summary says why when --days reaches back to then",
};

export function listLinesOfWaitsInSummary(waiting: WorkSummary["waitingForOwner"]): string[] {
  return waiting.map((each) =>
    each.kind === "queue_stopped"
      ? `the queue of the project, stopped ${describeSince(each)}: boros status says which command could not run, and boros goes on by itself once the trunk passes a rehearsal`
      : describeWait(each, WORDS_IN_SUMMARY),
  );
}
