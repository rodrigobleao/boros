import type { EventMeta } from "../envelope/event.ts";
import { evolve } from "../evolve/evolve.ts";
import type { CommitId } from "../plan/plan.ts";
import type { StreamId } from "../shared/ids.ts";
import type { Instant } from "../shared/instant.ts";
import type { StreamEvent } from "../state/events.ts";
import {
  isJoiningBeingRead,
  isOwedRoundAwaited,
  type JoiningBeingRead,
  type StateIn,
} from "../state/evolution.ts";
import { ABSENT, type StreamState, wantsPlace } from "../state/state.ts";
import type { StreamSnapshot } from "./schedule.ts";

type HappenedInProject = {
  readonly body: StreamEvent;
  readonly meta: Pick<EventMeta, "organization" | "project" | "occurredAt">;
};

export type StreamWithLog = Pick<StreamSnapshot, "id" | "state"> & {
  readonly history: readonly HappenedInProject[];
};

export type EntryLine = Pick<EventMeta, "organization" | "project"> & {
  readonly first: StreamId;
  readonly behind: readonly StreamId[];
};

type StreamInLine = {
  readonly id: StreamId;
  readonly joined: HappenedInProject["meta"];
  readonly integrationWentOn: boolean;
  readonly joinedReviewAskedAt: Instant | undefined;
  readonly integrationIsUnderWay: boolean;
  readonly isUrgentAndNotBegun: boolean;
};

const NO_STREAMS: ReadonlySet<StreamId> = new Set();

const EVENTS_OF_AN_INTEGRATION_THAT_WENT_ON: ReadonlySet<StreamEvent["type"]> = new Set([
  "ChangeRecorded",
  "EntryGatesAwaited",
  "OwedRoundAwaited",
  "StreamRebased",
  "ClashJoined",
  "JoinedReviewAsked",
  "JoiningUndone",
  "ChecksAwaited",
  "GatesAskedAgain",
  "GatesPassed",
]);

const RIGHT_BEFORE_WHEN_REVIEW_ANSWERED: Partial<
  Record<StreamEvent["type"], readonly StreamEvent["type"][]>
> = {
  ChecksAwaited: ["ReviewPassed"],
  EntryGatesAwaited: ["ChecksAwaited"],
  JoiningUndone: ["ReviewRejected", "ReviewFailed"],
};

function isReadyToEnterTrunk(
  state: StreamState,
): state is StateIn<"integrating" | "reverifying" | "proving" | "checking"> | JoiningBeingRead {
  const { status } = state;
  const isOnItsWay = status === "integrating" || status === "reverifying" || status === "proving";
  return isOnItsWay || isOwedRoundAwaited(state) || isJoiningBeingRead(state);
}

export function findHeadReadyToEnter(state: StreamState): CommitId | undefined {
  return isReadyToEnterTrunk(state) ? state.head : undefined;
}

function isReviewOfJoiningWaiting(state: StreamState, now: Instant): boolean {
  return isJoiningBeingRead(state) && !wantsPlace(state, now);
}

function eventsSinceJoiningLine(history: readonly HappenedInProject[]): readonly HappenedInProject[] {
  let state = ABSENT;
  let sinceJoining: readonly HappenedInProject[] = [];
  for (const event of history) {
    state = evolve(state, event.body);
    sinceJoining = isReadyToEnterTrunk(state) ? [...sinceJoining, event] : [];
  }
  return sinceJoining;
}

function didGoOnInTurn(
  { body: { type } }: HappenedInProject,
  place: number,
  events: readonly HappenedInProject[],
): boolean {
  const before = events[place - 1]?.body.type;
  const isAnswerOfReview = RIGHT_BEFORE_WHEN_REVIEW_ANSWERED[type]?.some((answer) => answer === before);
  return EVENTS_OF_AN_INTEGRATION_THAT_WENT_ON.has(type) && !isAnswerOfReview;
}

function compareWhenJoinedReviewsWereAsked(
  { joinedReviewAskedAt: one }: StreamInLine,
  { joinedReviewAskedAt: other }: StreamInLine,
): number {
  if (one === undefined || other === undefined)
    return Number(one === undefined) - Number(other === undefined);
  return one - other;
}

function compareTurnsInLine(one: StreamInLine, other: StreamInLine): number {
  return (
    Number(other.integrationWentOn) - Number(one.integrationWentOn) ||
    compareWhenJoinedReviewsWereAsked(one, other) ||
    Number(other.integrationIsUnderWay) - Number(one.integrationIsUnderWay) ||
    Number(other.isUrgentAndNotBegun) - Number(one.isUrgentAndNotBegun) ||
    (one.isUrgentAndNotBegun ? 0 : one.joined.occurredAt - other.joined.occurredAt)
  );
}

function isOfSameProject({ joined: one }: StreamInLine, { joined: other }: StreamInLine): boolean {
  return one.organization === other.organization && one.project === other.project;
}

export function linesOfStreamsReadyToEnter(
  streamsAsCreated: readonly StreamWithLog[],
  now: Instant,
  integrationsUnderWay: ReadonlySet<StreamId>,
  backAfterWaitOutsideLine: ReadonlySet<StreamId> = NO_STREAMS,
  urgent: ReadonlySet<StreamId> = NO_STREAMS,
): EntryLine[] {
  const inTurn = streamsAsCreated
    .flatMap(({ id, state, history }): StreamInLine[] => {
      const [joining, ...afterwards] = isReadyToEnterTrunk(state) ? eventsSinceJoiningLine(history) : [];
      if (joining === undefined || isReviewOfJoiningWaiting(state, now)) return [];
      const integrationWentOn = afterwards.some(didGoOnInTurn) && !backAfterWaitOutsideLine.has(id);
      const readingAsked = afterwards.find(({ body }) => body.type === "JoinedReviewAsked");
      const joinedReviewAskedAt = integrationWentOn ? readingAsked?.meta.occurredAt : undefined;
      const integrationIsUnderWay = integrationsUnderWay.has(id);
      const isUrgentAndNotBegun = urgent.has(id) && !integrationWentOn && !integrationIsUnderWay;
      const begun = { integrationWentOn, joinedReviewAskedAt, integrationIsUnderWay };
      return [{ id, joined: joining.meta, ...begun, isUrgentAndNotBegun }];
    })
    .toSorted(compareTurnsInLine);
  return inTurn.flatMap((stream) => {
    const [first, ...behind] = inTurn.filter((other) => isOfSameProject(stream, other));
    if (stream !== first) return [];
    const { organization, project } = stream.joined;
    return [{ organization, project, first: stream.id, behind: behind.map(({ id }) => id) }];
  });
}
