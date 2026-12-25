import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { PolicySchema } from "../policy/policy.ts";
import { StreamIdSchema } from "../shared/ids.ts";
import { InstantSchema } from "../shared/instant.ts";
import { plan } from "../testing/arbitraries.ts";
import { heldWorkThatWalksReach, policyThatClimbsAtOnceToANewPlan } from "../testing/held-work.ts";
import { apply } from "../testing/walk.ts";
import { ABSENT } from "../work/state.ts";
import { selectStartable } from "./schedule.ts";

const choices = fc.array(fc.nat(), { maxLength: 120, size: "max" });

const MOST_PLACES_OF_A_POLICY = 16;

const ROUTE_OF_A_RUNTIME_NO_WALK_HOLDS = { runtime: "elsewhere" };

const WALKS_THAT_REACH_A_HELD_NEW_PLAN = 300;

describe("every place of a policy taken by diagnoses, new plans and reviews that wait out a hold", () => {
  it("leaves a stream on a route that no hold covers to start while every hold is in force, and not once every hold ended", async () => {
    const waiting = StreamIdSchema.parse("waiting");
    const seen = new Set<string>();
    await fc.assert(
      fc.property(plan, policyThatClimbsAtOnceToANewPlan, choices, (steps, limits, picks) => {
        const held = heldWorkThatWalksReach(steps, limits, picks).slice(0, MOST_PLACES_OF_A_POLICY);
        if (held.length === 0) return;
        const places = PolicySchema.parse({
          ...limits,
          maxConcurrentStreams: held.length,
          routes: { ...limits.routes, implement: ROUTE_OF_A_RUNTIME_NO_WALK_HOLDS },
        });
        const planned = apply(ABSENT, { type: "PlanStream", intent: "a request", plan: steps }, places).after;
        const snapshots = [
          ...held.map(({ state }, index) => ({ id: StreamIdSchema.parse(`held-${index}`), state })),
          { id: waiting, state: planned },
        ];
        const ends = held.map(({ holdEndsAt }) => holdEndsAt);
        const whileEveryHoldIsInForce = InstantSchema.parse(Math.min(...ends) - 1);
        const onceEveryHoldEnded = InstantSchema.parse(Math.max(...ends));
        expect(selectStartable(snapshots, places, whileEveryHoldIsInForce)).toEqual([waiting]);
        expect(selectStartable(snapshots, places, onceEveryHoldEnded)).toEqual([]);
        for (const { state } of held) seen.add(state.status);
      }),
      { numRuns: WALKS_THAT_REACH_A_HELD_NEW_PLAN },
    );
    expect([...seen].sort()).toEqual(["diagnosing", "replanning", "reviewing"]);
  });
});
