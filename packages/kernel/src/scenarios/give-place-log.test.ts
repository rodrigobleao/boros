import { describe, expect, it } from "vitest";
import { evolve } from "../evolve/evolve.ts";
import { StreamCommandSchema } from "../state/commands.ts";
import { TEST_POLICY } from "../testing/arbitraries.ts";
import { planned, start, told } from "../testing/telling.ts";

const running = told(TEST_POLICY, planned(TEST_POLICY), start).after;

describe("a log that says that a place was given", () => {
  const given = { type: "PlaceGiven", step: 0, attempt: 1, agentBegan: false } as const;
  const toldTo = { type: "StreamGivingPlace", step: 0, attempt: 1 } as const;

  it("makes no sense when no run was told to give it", () => {
    for (const state of [running, planned(TEST_POLICY)])
      expect(evolve(state, given)).toEqual({
        status: "inconsistent",
        event: "PlaceGiven",
        previous: state.status,
      });
  });

  it("makes no sense when the stream was told so with no run under way", () => {
    expect(evolve(planned(TEST_POLICY), toldTo)).toMatchObject({ status: "inconsistent", previous: "ready" });
  });

  it("is given by a report that says only the truth of its agent", () => {
    const said = { type: "ReportEffectFailure", ask: 1, why: "It was never started.", agentNotBegun: true };
    expect(StreamCommandSchema.parse(said)).toStrictEqual(said);
    expect(StreamCommandSchema.safeParse({ ...said, agentNotBegun: false }).success).toBe(false);
  });
});
