import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { effectsAfter } from "../effects/effects.ts";
import { PolicySchema } from "../policy/policy.ts";
import { selectStartable } from "../scheduling/schedule.ts";
import { StreamIdSchema } from "../shared/ids.ts";
import type { StreamCommand } from "../state/commands.ts";
import { ABSENT } from "../state/state.ts";
import { plan } from "../testing/arbitraries.ts";
import { heldWorkThatWalksReach, policyThatClimbsAtOnceToANewPlan } from "../testing/held-work.ts";
import { apply, instantAt } from "../testing/walk.ts";

const choices = fc.array(fc.nat(), { maxLength: 120, size: "max" });

const wordsOfTheOwnerOrNone = fc.option(fc.string({ minLength: 1, maxLength: 40 }), { nil: undefined });

const cancelOf = (words: string | undefined): StreamCommand =>
  words === undefined ? { type: "CancelStream" } : { type: "CancelStream", why: words };

const AFTER_EVERY_HOLD_OF_A_WALK = instantAt(100_000);

const WALKS_THAT_REACH_A_HELD_NEW_PLAN = { numRuns: 1_500, seed: 1 };

function withoutWhatWasLetIn<State extends object>(state: State): State | (State & { letIn: undefined }) {
  return "letIn" in state ? { ...state, letIn: undefined } : state;
}

describe("a stream whose diagnosis, new plan or review was put off and carries its hold, whatever the hour", () => {
  it("is parked at once where it was when it is cancelled, in the words of the owner, with its end announced, and leaves the only place to another stream", async () => {
    const [first, other] = [StreamIdSchema.parse("first"), StreamIdSchema.parse("other")];
    const seen = new Set<string>();
    await fc.assert(
      fc.property(
        plan,
        policyThatClimbsAtOnceToANewPlan,
        choices,
        wordsOfTheOwnerOrNone,
        (steps, any, picks, words) => {
          const limits = PolicySchema.parse({ ...any, maxConcurrentStreams: 1 });
          const planned = apply(
            ABSENT,
            { type: "PlanStream", intent: "a request", plan: steps },
            limits,
          ).after;
          const detail = words ?? "The stream was cancelled.";
          for (const { state } of heldWorkThatWalksReach(steps, limits, picks)) {
            const turn = apply(state, cancelOf(words), limits);
            expect(turn.events).toEqual([{ type: "StreamParked", reason: "cancelled", detail }]);
            if (turn.after.status !== "parked")
              throw new Error(`A cancel left the stream ${turn.after.status}.`);
            const { record, ...doing } = state;
            expect(turn.after).toMatchObject({ reason: "cancelled", detail });
            expect(turn.after.at).toStrictEqual(withoutWhatWasLetIn(doing));
            expect(turn.after.record).toStrictEqual(record);
            expect(effectsAfter(turn.before, turn.events).effects).toEqual([
              { kind: "Announce", ending: "parked" },
            ]);
            const snapshots = [
              { id: first, state: turn.after },
              { id: other, state: planned },
            ];
            expect(selectStartable(snapshots, limits, AFTER_EVERY_HOLD_OF_A_WALK)).toEqual([other]);
            seen.add(state.status);
          }
        },
      ),
      WALKS_THAT_REACH_A_HELD_NEW_PLAN,
    );
    expect([...seen].sort()).toEqual(["analyzing", "diagnosing", "replanning", "reviewing"]);
  });
});
