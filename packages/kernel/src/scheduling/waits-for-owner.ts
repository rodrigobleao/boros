import type { CommitId } from "../plan/plan.ts";
import { ABSENT, needsAuthorization, type StreamState, type StreamStatus } from "../state/state.ts";
import { endingOfStreamLeftAsIs } from "./after.ts";

export type StreamThatMayWait = {
  readonly kind: "stream";
  readonly state: StreamState;
  readonly willBeTakenUpAgain: boolean;
  readonly isQueueOfProjectStopped: boolean;
  readonly cameAfter?: StreamState | undefined;
};

export type IssueThatMayWait = {
  readonly kind: "issue";
  readonly newestAnswer: string;
  readonly areIssuesOfProjectRead: boolean;
};

export type QueueStopThatMayWait = {
  readonly kind: "queue_stop";
  readonly isStanding: boolean;
};

export type RefusedVersionThatMayWait = {
  readonly kind: "refused_version";
  readonly isTrunkOfProjectFollowed: boolean;
  readonly isNewestRefusal: boolean;
  readonly stage: string;
  readonly ranWhenRefused: CommitId;
  readonly startedSince: readonly (CommitId | undefined)[];
};

export type MayWaitForOwner =
  StreamThatMayWait | IssueThatMayWait | QueueStopThatMayWait | RefusedVersionThatMayWait;

function isNamedStreamLeftToOwner(cameAfter: StreamState = ABSENT): boolean {
  const how = endingOfStreamLeftAsIs(cameAfter);
  return how === "cancelled" || how === "unreadable";
}

function isStreamWaitingForOwner(stream: StreamThatMayWait): boolean {
  const { state } = stream;
  if (state.status !== "parked") return false;
  switch (state.reason) {
    case "cancelled":
      return false;
    case "after_ended":
      return isNamedStreamLeftToOwner(stream.cameAfter);
    case "could_not_run":
      return !stream.isQueueOfProjectStopped && !stream.willBeTakenUpAgain;
    default:
      return !stream.willBeTakenUpAgain;
  }
}

function isRefusedVersionWaitingForOwner(refused: RefusedVersionThatMayWait): boolean {
  if (!refused.isTrunkOfProjectFollowed || !refused.isNewestRefusal || refused.stage === "putBack") {
    return false;
  }
  return refused.startedSince.every((commit) => commit === undefined || commit === refused.ranWhenRefused);
}

export function isWaitingForOwner(thing: MayWaitForOwner): boolean {
  switch (thing.kind) {
    case "stream":
      return isStreamWaitingForOwner(thing);
    case "issue":
      return thing.areIssuesOfProjectRead && thing.newestAnswer === "needs_decision";
    case "queue_stop":
      return thing.isStanding;
    case "refused_version":
      return isRefusedVersionWaitingForOwner(thing);
  }
}

export function findCommitKeptForAuthorization(state: StreamState): CommitId | undefined {
  if (state.status !== "parked" || !needsAuthorization(state)) return undefined;
  const whereItStopped: { readonly status: StreamStatus; readonly head?: CommitId | undefined } = state.at;
  return whereItStopped.head;
}
