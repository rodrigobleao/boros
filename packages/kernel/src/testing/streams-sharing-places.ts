import * as fc from "fast-check";
import type { Policy } from "../policy/policy.ts";
import type { StreamSnapshot } from "../scheduling/schedule.ts";
import { StreamIdSchema } from "../shared/ids.ts";
import type { Instant } from "../shared/instant.ts";
import { isAtWork, type StreamStatus, wantsPlace } from "../state/state.ts";
import { plan, policy } from "./arbitraries.ts";
import { cancel, told } from "./telling.ts";
import { instantAt, lastState, walk } from "./walk.ts";

export type StreamInCase = StreamSnapshot & { readonly isUnderWay: boolean; readonly takesNoPlace: boolean };
export type CaseOfPlaces = {
  readonly streams: readonly StreamInCase[];
  readonly limits: Policy;
  readonly now: Instant;
  readonly places: number;
};

const ONCE_EVERY_HOLD_ENDED = instantAt(1_000);
export const givePlaceAtAnyTime = { type: "GivePlace", toldAt: ONCE_EVERY_HOLD_ENDED };
export const lastWordOfSession = { type: "ReportEffectFailure", ask: 0, why: "The session was stopped." };
const TOLD_AT_WORK: Record<string, readonly object[]> = {
  leftAtWork: [],
  toldToGive: [givePlaceAtAnyTime],
  gave: [givePlaceAtAnyTime, lastWordOfSession],
  cancelled: [cancel],
};

const drawnStream = fc.record({
  steps: plan,
  picks: fc.oneof(fc.constant([]), fc.array(fc.nat(), { maxLength: 25, size: "max" })),
  toldAtWork: fc.constantFrom(undefined, "leftAtWork", "leftAtWork", "gave", "toldToGive", "cancelled"),
  isUrgent: fc.nat({ max: 2 }).map((drawn) => drawn === 0),
  sessionBeganAt: fc.option(fc.nat({ max: 5 }).map(instantAt), { nil: undefined }),
  isUnderWay: fc.nat({ max: 3 }).map((drawn) => drawn > 0),
  takesNoPlace: fc.nat({ max: 9 }).map((drawn) => drawn === 0),
});

export const casesOfPlaces: fc.Arbitrary<CaseOfPlaces> = fc
  .record({
    drawn: fc.array(drawnStream, { minLength: 3, maxLength: 10 }),
    limits: policy,
    now: fc.constantFrom(instantAt(10), ONCE_EVERY_HOLD_ENDED),
    places: fc.integer({ min: 1, max: 5 }),
    atWorkOverPlaces: fc.constantFrom(0, 0, 1, 2),
  })
  .map(({ drawn, limits, now, places, atWorkOverPlaces }) => {
    const streams = drawn.map(({ steps, picks, toldAtWork, ...rest }, index) => {
      const walked = walk(steps, limits, picks, true);
      const lastAtWork = walked.map(({ after }) => after).findLast(isAtWork);
      const state =
        toldAtWork === undefined || lastAtWork === undefined
          ? lastState(walked)
          : told(limits, lastAtWork, ...(TOLD_AT_WORK[toldAtWork] ?? [])).after;
      return { ...rest, id: StreamIdSchema.parse(`stream-${index}`), state };
    });
    const mostAtWork = places + atWorkOverPlaces;
    return { streams: keepWorkUnderWayWithin(streams, now, mostAtWork), limits, now, places };
  });

export const REPOSITORY_ALONE: ReadonlySet<StreamStatus> = new Set(["sealing", "integrating"]);
export function isAtWorkHere({ state, isUnderWay, takesNoPlace }: StreamInCase, now: Instant): boolean {
  return isUnderWay && !takesNoPlace && wantsPlace(state, now) && !REPOSITORY_ALONE.has(state.status);
}

function keepWorkUnderWayWithin(
  streams: readonly StreamInCase[],
  now: Instant,
  mostAtWork: number,
): StreamInCase[] {
  const kept = new Set(streams.filter((each) => isAtWorkHere(each, now)).slice(0, mostAtWork));
  return streams.map((each) =>
    isAtWorkHere(each, now) && !kept.has(each) ? { ...each, isUnderWay: false } : each,
  );
}
