import {
  hasSessionThatMayGivePlace,
  type Instant,
  InstantSchema,
  isWaitingForLastWord,
  MS_PER_MINUTE,
  type Policy,
  type StreamId,
  type StreamSnapshot,
  selectSessionsToEnd,
} from "@boros/kernel";
import { WaitGivenUp } from "../agent/closing.ts";
import { systemCommandMeta } from "../log/handle-command.ts";
import { findEventThatAsked } from "../log/history.ts";
import type { OpenStream } from "../log/open-streams.ts";
import { saidBy } from "../log/troubles.ts";
import type { Application, PendingEffect, WorkTransaction } from "../ports.ts";
import { addNamedStreamsToSnapshots } from "../requests/after.ts";
import { findStreamsWaitingForNextTry } from "./effects-due.ts";
import { endSessionForItsPlace, subjectOfPlaceGiven } from "./give-place.ts";

export const PLACE_NOT_LEFT_LOOK_AGAIN_MS = MS_PER_MINUTE;

type WhoIsUrgent = {
  readonly urgent: ReadonlySet<StreamId>;
  readonly pending: readonly PendingEffect[];
};

export type WhoTakesPlaces = {
  readonly atWork: ReadonlySet<StreamId>;
  readonly leftAtWork: ReadonlySet<StreamId>;
  readonly takingNoPlace: ReadonlySet<StreamId>;
};

function findBeginningOfSession({ state, history }: OpenStream, now: Instant): Instant | undefined {
  if (!hasSessionThatMayGivePlace(state, now)) return undefined;
  return findEventThatAsked(history, state.ask)?.meta.occurredAt;
}

export async function tellSchedulerWhoIsUrgent(
  tx: Pick<WorkTransaction, "eventsOf">,
  open: readonly OpenStream[],
  { urgent, pending }: WhoIsUrgent,
  policy: Policy,
  now: Instant,
): Promise<readonly OpenStream[]> {
  if (!open.some(({ id }) => urgent.has(id))) return open;
  // why: an urgent stream that still comes after another would be counted in a place that it cannot take; held by "leaves the place to the work of the others while it comes after a stream that is not in the trunk"
  const withNamed = await addNamedStreamsToSnapshots(tx, open, policy);
  const waitingForNextTry = findStreamsWaitingForNextTry(pending, now);
  return withNamed.map((stream) => ({
    ...stream,
    isUrgent: urgent.has(stream.id) && !waitingForNextTry.has(stream.id),
    sessionBeganAt: findBeginningOfSession(stream, now),
  }));
}

export function isToldToGiveItsPlace({ state }: Pick<StreamSnapshot, "state">): boolean {
  return state.status !== "stopping" && isWaitingForLastWord(state);
}

export function findSessionsToEnd<Read extends StreamSnapshot>(
  streams: readonly Read[],
  policy: Policy,
  now: Instant,
  { atWork, takingNoPlace }: WhoTakesPlaces,
): Read[] {
  const named = new Set(selectSessionsToEnd(streams, policy, now, atWork, takingNoPlace));
  return streams.filter(
    (stream) => named.has(stream.id) || (atWork.has(stream.id) && isToldToGiveItsPlace(stream)),
  );
}

export function listLooksAtPlacesNotLeft(
  sessionsToEnd: readonly StreamSnapshot[],
  { leftAtWork }: WhoTakesPlaces,
  now: Instant,
): Instant[] {
  const isPlaceAwaited = sessionsToEnd.length > 0 || leftAtWork.size > 0;
  return isPlaceAwaited ? [InstantSchema.parse(now + PLACE_NOT_LEFT_LOOK_AGAIN_MS)] : [];
}

export class SessionsEndedForPlaces {
  private readonly app: Application;
  private readonly ending = new Set<StreamId>();

  constructor(app: Application) {
    this.app = app;
  }

  startEndingSessions(streams: readonly Pick<OpenStream, "id" | "origin">[]): void {
    for (const stream of streams) {
      if (this.ending.has(stream.id)) continue;
      this.ending.add(stream.id);
      const ended = this.endSession(stream).finally(() => this.ending.delete(stream.id));
      this.app.closing?.keepWorkUntilItEnds(ended);
    }
  }

  private async endSession({ id, origin }: Pick<OpenStream, "id" | "origin">): Promise<void> {
    try {
      await endSessionForItsPlace(this.app, systemCommandMeta(this.app, origin), id);
    } catch (failure) {
      if (failure instanceof WaitGivenUp) return;
      this.app.troubles.tell(subjectOfPlaceGiven(id), [
        `The stream ${id} was to give its place to an urgent one, and the order could not be recorded. It is given again at a later look at the work. ${saidBy(failure)}`,
      ]);
    }
  }
}
