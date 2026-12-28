import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { type StreamId, StreamIdSchema } from "../../shared/ids.ts";
import { plan, policy, TEST_POLICY } from "../../testing/arbitraries.ts";
import { ONE_STEP, planned, start, told } from "../../testing/telling.ts";
import { instantAt, lastState, walk } from "../../testing/walk.ts";
import { placesHeld, type StreamSnapshot, selectStartable, waitingForPlace } from "../schedule.ts";

type StreamThatMayTakeNoPlace = StreamSnapshot & { readonly takesNoPlace: boolean };

const NOTHING_UNDER_WAY = new Set<never>();
const AFTER_EVERY_HOLD_OF_A_WALK = instantAt(1_000_000);

const streams: fc.Arbitrary<StreamThatMayTakeNoPlace[]> = fc
  .array(fc.tuple(plan, policy, fc.array(fc.nat(), { maxLength: 20 }), fc.boolean()), { maxLength: 12 })
  .map((walks) =>
    walks.map(([steps, limits, picks, takesNoPlace], index) => ({
      id: StreamIdSchema.parse(`stream-${index}`),
      state: lastState(walk(steps, limits, picks, false)),
      takesNoPlace,
    })),
  );

const idsOf = (snapshots: readonly StreamSnapshot[]): StreamId[] => snapshots.map(({ id }) => id);

describe("streams that are told to take no place", () => {
  it("neither start nor hold a place nor wait for one, and leave every other stream as if they were not there", async () => {
    const seen = { keptFromStarting: 0, keptFromHolding: 0 };
    await fc.assert(
      fc.property(streams, policy, (snapshots, limits) => {
        const now = AFTER_EVERY_HOLD_OF_A_WALK;
        const others = snapshots.filter(({ takesNoPlace }) => !takesNoPlace);
        const takingNoPlace = new Set(idsOf(snapshots.filter((stream) => stream.takesNoPlace)));

        expect(selectStartable(snapshots, limits, now, takingNoPlace)).toEqual(
          selectStartable(others, limits, now),
        );
        for (const places of [placesHeld, waitingForPlace]) {
          expect(places(snapshots, limits, now, NOTHING_UNDER_WAY, takingNoPlace)).toEqual(
            places(others, limits, now, NOTHING_UNDER_WAY),
          );
        }
        const isKept = (id: StreamId) => takingNoPlace.has(id);
        if (selectStartable(snapshots, limits, now).some(isKept)) seen.keptFromStarting += 1;
        if (placesHeld(snapshots, limits, now, NOTHING_UNDER_WAY).some(isKept)) seen.keptFromHolding += 1;
      }),
    );
    expect(seen.keptFromStarting).toBeGreaterThan(0);
    expect(seen.keptFromHolding).toBeGreaterThan(0);
  });

  it("leave the only place to a younger stream that may start, whether they are ready or at work", () => {
    const limits = { ...TEST_POLICY, maxConcurrentStreams: 1 };
    const [kept, younger] = [StreamIdSchema.parse("kept"), StreamIdSchema.parse("younger")];
    const running = told(limits, planned(limits, ONE_STEP), start).after;
    const now = instantAt(0);
    for (const state of [planned(limits, ONE_STEP), running]) {
      const snapshots = [
        { id: kept, state },
        { id: younger, state: planned(limits, ONE_STEP) },
      ];
      expect(selectStartable(snapshots, limits, now)).not.toContain(younger);
      expect(selectStartable(snapshots, limits, now, new Set([kept]))).toEqual([younger]);
    }
  });
});
