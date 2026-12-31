import { describe, expect, it } from "vitest";
import { evolve } from "../evolve/evolve.ts";
import { StreamCommandSchema } from "../state/commands.ts";
import { StreamEventSchema } from "../state/events.ts";
import { TEST_POLICY } from "../testing/arbitraries.ts";
import { LADDER_LIMITS } from "../testing/ladder-end.ts";
import { planned, reviewing, start, told } from "../testing/telling.ts";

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

  it("makes no sense when it names other work than the one under way", () => {
    const reviewed = reviewing(LADDER_LIMITS);
    const ofReview = { type: "StreamGivingPlace", work: "review", step: 0, attempt: 1 } as const;
    const givenByReview = { ...given, work: "review" } as const;
    const givingReview = evolve(reviewed, ofReview);
    const taken = { type: "PlaceTakenAgain", step: 0, attempt: 1, route: { runtime: "claude" } } as const;
    const gaveReview = evolve(givingReview, givenByReview);
    expect(evolve(gaveReview, { ...taken, work: "review" }).status).toBe("reviewing");
    for (const [state, event] of [
      [reviewed, toldTo],
      [running, ofReview],
      [reviewed, givenByReview],
      [givingReview, given],
      [evolve(running, toldTo), givenByReview],
      [gaveReview, { ...taken, work: "planning" }],
      [givingReview, { ...taken, work: "review" }],
      [running, { ...taken, work: "review" }],
      [planned(LADDER_LIMITS), { ...taken, work: "review" }],
    ] as const) {
      expect(evolve(state, event)).toEqual({
        status: "inconsistent",
        event: event.type,
        previous: state.status,
      });
    }
  });

  it("makes no sense when a stream is told to stop with no work under way, also one that gave its place", () => {
    const giving = told(LADDER_LIMITS, reviewing(LADDER_LIMITS), { type: "GivePlace" }).after;
    const gave = evolve(giving, { ...given, work: "review" });
    const stopping = { type: "StreamStopping", why: "It is not wanted." } as const;
    expect(evolve(giving, stopping).status).toBe("stopping");
    for (const state of [gave, planned(LADDER_LIMITS)]) {
      expect(evolve(state, stopping)).toEqual({
        status: "inconsistent",
        event: "StreamStopping",
        previous: state.status,
      });
    }
  });

  it("names no work of a run, and always the work that is taken up again", () => {
    const taken = { type: "PlaceTakenAgain", work: "planning", route: { runtime: "claude" } };
    const isRead = (event: object) => StreamEventSchema.safeParse(event).success;
    expect(isRead(taken)).toBe(true);
    expect(isRead({ ...taken, work: undefined })).toBe(false);
    for (const event of [taken, given, toldTo]) expect(isRead({ ...event, work: "run" })).toBe(false);
  });

  it("is given by a report that says only the truth of its agent", () => {
    const said = { type: "ReportEffectFailure", ask: 1, why: "It was never started.", agentNotBegun: true };
    expect(StreamCommandSchema.parse(said)).toStrictEqual(said);
    expect(StreamCommandSchema.safeParse({ ...said, agentNotBegun: false }).success).toBe(false);
  });
});
