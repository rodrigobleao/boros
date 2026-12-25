import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { StreamIdSchema } from "../shared/ids.ts";
import { plan, policy } from "../testing/arbitraries.ts";
import { apply, instantAt, walk } from "../testing/walk.ts";
import {
  ABSENT,
  isWaitingForDefectsReport,
  isWaitingForSecondReading,
  type StreamState,
} from "../work/state.ts";
import { selectStartable } from "./schedule.ts";

/** Later than any hold of a walk, so that no runtime keeps a stream from starting. */
const AFTER_EVERY_HOLD = instantAt(100_000);

/**
 * What a stream has under way, said here status by status: the `checks` when only the ones at the
 * remote are left, and `nothing` for a stream that waits for a start or that is over.
 */
function underWay(state: StreamState): string {
  switch (state.status) {
    case "verifying":
    case "reverifying":
      return state.awaits;
    case "absent":
    case "queued":
    case "ready":
    case "parked":
    case "inconsistent":
      return "nothing";
    case "merged":
      if (isWaitingForDefectsReport(state)) return "report of defects";
      return isWaitingForSecondReading(state) ? "second reading" : "nothing";
    default:
      return state.status;
  }
}

/** One walk in twenty comes to a diagnosis: with this many, that none does is not to be met. */
const WALKS_THAT_REACH_A_DIAGNOSIS = 300;

/** What keeps nothing of this machine busy, of what `underWay` answers. */
const NOT_ON_THIS_MACHINE = new Set(["checks", "report of defects", "nothing"]);

/** Whether a stream waits for the scheduler: to plan it, or to start its next step. */
const waitsForAStart = (state: StreamState) => state.status === "ready" || state.status === "queued";

describe("the only place of one machine", () => {
  it("gives the only place to another stream while the first waits only for the checks at the remote, and not while a run, a round of gates here, a diagnosis, a review or a second reading is under way", async () => {
    const [first, other] = [StreamIdSchema.parse("first"), StreamIdSchema.parse("other")];
    const seen = new Set<string>();
    await fc.assert(
      fc.property(plan, policy, fc.array(fc.nat(), { maxLength: 120, size: "max" }), (steps, any, picks) => {
        const limits = { ...any, maxConcurrentStreams: 1 };
        const planned = apply(ABSENT, { type: "PlanStream", intent: "a request", plan: steps }, limits).after;
        const states = walk(steps, limits, picks, true).map((turn) => turn.after);
        for (const state of states.filter((each) => !waitsForAStart(each))) {
          const snapshots = [
            { id: first, state },
            { id: other, state: planned },
          ];
          const started = selectStartable(snapshots, limits, AFTER_EVERY_HOLD);
          expect(started).toEqual(NOT_ON_THIS_MACHINE.has(underWay(state)) ? [other] : []);
          seen.add(underWay(state));
        }
      }),
      { numRuns: WALKS_THAT_REACH_A_DIAGNOSIS },
    );
    expect([...seen]).toEqual(
      expect.arrayContaining(["checks", "running", "gates", "diagnosing", "reviewing", "second reading"]),
    );
  });
});
