import { describe, expect, it } from "vitest";
import { type Policy, PolicySchema } from "../policy/policy.ts";
import { TEST_POLICY } from "../testing/arbitraries.ts";
import { planned, TWO_STEPS } from "../testing/telling.ts";
import { DIAGNOSIS, FINDING } from "../testing/walk.ts";
import { climb, nextRung } from "./ladder.ts";
import type { Progress } from "./progress.ts";
import type { Feedback } from "./run.ts";
import type { StreamState } from "./state.ts";

const strongest = { runtime: "claude", model: "the-strongest" };
const another = { runtime: "claude", model: "another" };
const third = { runtime: "scripted", model: "a-third" };
const planner = { runtime: "claude", model: "the-planner" };

/** A policy that names some of the rungs, with gates that are believed at once. */
function naming(routes: object, rest: object = {}): Policy {
  return PolicySchema.parse({
    ...TEST_POLICY,
    gates: { rerunsOnFailure: 0 },
    ...rest,
    routes: { ...TEST_POLICY.routes, ...routes },
  });
}

const EVERY_RUNG = naming({
  diagnose: strongest,
  rescue: strongest,
  compete: [another, third],
  plan: planner,
});
const NO_RUNG = naming({}, { replan: { times: 0 } });

const GAVE_UP: Feedback = { kind: "run_failed", why: "it does not build" };
const REFUSED: Feedback = { kind: "gate_failed", gate: "tests", detail: "1 failed" };
const SENT_BACK: Feedback = { kind: "review_rejected", findings: [FINDING] };
const CLASHED: Feedback = { kind: "conflict" };

/** The progress of a stream that waits for a start, with what a test says of it. */
function progress(part: Partial<Progress> = {}, state: StreamState = planned()): Progress {
  if (state.status !== "ready") throw new Error(state.status);
  return { ...state, ...part };
}

/** A step whose attempts are over, under the default policy. */
const spent = (part: Partial<Progress> = {}) => progress({ attempt: 2, ...part });

describe("the ladder, rung by rung", () => {
  it("gives the same hands another try while the step has attempts left, and not one more", () => {
    expect(nextRung(progress({ attempt: 1 }), EVERY_RUNG, GAVE_UP)).toEqual({ kind: "retry" });
    expect(nextRung(progress({ attempt: 2 }), EVERY_RUNG, GAVE_UP).kind).toBe("diagnose");
    expect(nextRung(progress({ attempt: 2 }), EVERY_RUNG, CLASHED).kind).not.toBe("retry");
  });

  it("counts the tries of a change that a review sent back in rounds of review, whatever its attempts", () => {
    const read = (reviewRound: number, attempt: number) =>
      progress({ reviewRound, attempt, allSealed: true });
    expect(nextRung(read(1, 2), EVERY_RUNG, SENT_BACK)).toEqual({ kind: "retry" });
    expect(nextRung(read(2, 1), EVERY_RUNG, SENT_BACK)).toEqual({
      kind: "rescue",
      clean: false,
      newSession: true,
    });
  });

  it("asks for a diagnosis once the attempts are over, of the route that the policy names", () => {
    expect(nextRung(spent(), EVERY_RUNG, REFUSED)).toEqual({ kind: "diagnose", route: strongest });
  });

  it("asks for no second diagnosis of a step, whether the first one found the cause or not", () => {
    const found = spent({ diagnosis: { kind: "found", ...DIAGNOSIS } });
    expect(nextRung(found, EVERY_RUNG, REFUSED)).toEqual({ kind: "rescue", clean: true, newSession: true });
    expect(nextRung(spent({ diagnosis: { kind: "missing" } }), EVERY_RUNG, REFUSED).kind).toBe("rescue");
  });

  it("skips a rung that the policy does not name", () => {
    expect(nextRung(spent(), naming({ rescue: strongest }), REFUSED)).toEqual({
      kind: "rescue",
      clean: true,
      newSession: true,
    });
    expect(nextRung(spent(), naming({ compete: [another] }), REFUSED)).toEqual({
      kind: "compete",
      contender: 0,
    });
    expect(nextRung(spent(), naming({}), REFUSED)).toEqual({ kind: "replan", step: 0 });
    expect(nextRung(spent(), NO_RUNG, REFUSED)).toEqual({ kind: "park" });
  });

  it("hands the stream to the rescue once, and to each contender once, in the order of the policy", () => {
    const rescued = spent({ diagnosis: { kind: "missing" }, rescued: true });
    expect(nextRung(rescued, EVERY_RUNG, REFUSED)).toEqual({ kind: "compete", contender: 0 });
    expect(nextRung({ ...rescued, contender: 0 }, EVERY_RUNG, REFUSED)).toEqual({
      kind: "compete",
      contender: 1,
    });
    expect(nextRung({ ...rescued, contender: 1 }, EVERY_RUNG, REFUSED)).toEqual({ kind: "replan", step: 0 });
  });

  it("does not go back to the rescue from a contender, when the policy names a rescue only later", () => {
    const held = spent({ diagnosis: { kind: "missing" }, contender: 0 });
    expect(nextRung(held, EVERY_RUNG, REFUSED)).toEqual({ kind: "compete", contender: 1 });
  });

  it("plans again what is left as many times as the policy says, and then parks the stream", () => {
    const tried = spent({ diagnosis: { kind: "missing" }, rescued: true, contender: 1 });
    expect(nextRung(tried, EVERY_RUNG, REFUSED)).toEqual({ kind: "replan", step: 0 });
    expect(nextRung({ ...tried, replans: 1 }, EVERY_RUNG, REFUSED)).toEqual({ kind: "park" });
    expect(nextRung(tried, naming(EVERY_RUNG.routes, { replan: { times: 0 } }), REFUSED)).toEqual({
      kind: "park",
    });
  });

  it("repairs a change that is committed where it is: its tries, the rescue from the commit, and no other rung", () => {
    const committed = spent({ allSealed: true });
    expect(nextRung(committed, EVERY_RUNG, REFUSED)).toEqual({
      kind: "rescue",
      clean: false,
      newSession: true,
    });
    expect(nextRung({ ...committed, rescued: true }, EVERY_RUNG, REFUSED)).toEqual({ kind: "park" });
    expect(nextRung({ ...committed, rescued: true }, EVERY_RUNG, CLASHED)).toEqual({ kind: "park" });
    expect(nextRung({ ...committed, attempt: 1 }, EVERY_RUNG, CLASHED)).toEqual({ kind: "retry" });
  });

  it.each([
    ["another model", another, strongest, true],
    ["the same model of another runtime", { runtime: "scripted", model: "another" }, another, true],
    ["a model, when the hands before named none", { runtime: "claude" }, strongest, true],
    ["no model, when the hands before named one", strongest, { runtime: "claude" }, true],
    ["the same model", strongest, strongest, false],
    ["the same model at another effort", strongest, { ...strongest, effort: "high" }, false],
    ["no model, like the hands before", { runtime: "claude" }, { runtime: "claude" }, false],
  ])(
    "hands a committed change to a rescue of %s, with a session of its own only when it is another",
    (_, implement, rescue, newSession) => {
      const limits = naming({ implement, rescue });
      const committed = spent({ allSealed: true, session: "worker" });
      expect(nextRung(committed, limits, REFUSED)).toEqual({ kind: "rescue", clean: false, newSession });
      expect(climb(committed, 0, limits, REFUSED)).toEqual([
        {
          type: "StepRetryGranted",
          step: 0,
          attempt: 3,
          feedback: REFUSED,
          rescue: true,
          clean: false,
          newSession,
        },
      ]);
    },
  );

  it("starts a step again in a session of its own, also when the rescue is of the same model", () => {
    const limits = naming({ implement: strongest, rescue: strongest });
    expect(nextRung(spent(), limits, REFUSED)).toEqual({ kind: "rescue", clean: true, newSession: true });
  });
});

describe("the event that takes a rung", () => {
  const granted = { type: "StepRetryGranted", step: 0, feedback: REFUSED };

  it("grants the next attempt to the same hands, which go on from the work", () => {
    expect(climb(progress(), 0, EVERY_RUNG, REFUSED)).toEqual([
      { ...granted, attempt: 2, rescue: false, clean: false, newSession: false },
    ]);
  });

  it("starts the attempts over for a change that a review sent back, by the same hands and by the rescue", () => {
    const read = progress({ attempt: 2, reviewRound: 1, allSealed: true });
    const sentBack = { type: "StepRetryGranted", step: 0, attempt: 1, feedback: SENT_BACK };
    expect(climb(read, 0, EVERY_RUNG, SENT_BACK)).toEqual([
      { ...sentBack, rescue: false, clean: false, newSession: false },
    ]);
    expect(climb({ ...read, reviewRound: 2 }, 0, EVERY_RUNG, SENT_BACK)).toEqual([
      { ...sentBack, rescue: true, clean: false, newSession: true },
    ]);
  });

  it("says who diagnoses, who is handed the step and who plans again, with the failure that led there", () => {
    const second = progress({ step: 1, attempt: 2 }, planned(EVERY_RUNG, TWO_STEPS));
    expect(climb(second, 0, EVERY_RUNG, REFUSED)).toEqual([
      { type: "DiagnosisStarted", step: 1, feedback: REFUSED, route: strongest },
    ]);
    const asked = { ...second, diagnosis: { kind: "missing" } as const };
    expect(climb(asked, 0, EVERY_RUNG, REFUSED)).toEqual([
      { ...granted, step: 1, attempt: 3, rescue: true, clean: true, newSession: true },
    ]);
    expect(climb({ ...asked, attempt: 3, rescued: true }, 0, EVERY_RUNG, REFUSED)).toEqual([
      { ...granted, step: 1, attempt: 4, rescue: false, contender: 0, clean: true, newSession: true },
    ]);
    expect(climb({ ...asked, attempt: 5, rescued: true, contender: 1 }, 0, EVERY_RUNG, REFUSED)).toEqual([
      { type: "ReplanningStarted", step: 1, feedback: REFUSED, route: planner },
    ]);
  });

  it("parks the stream for its attempts, or for reviews that do not converge, saying what was wrong", () => {
    expect(climb(spent(), 0, NO_RUNG, GAVE_UP)).toEqual([
      {
        type: "StreamParked",
        reason: "attempts_exhausted",
        detail: "it does not build",
        causeLiesIn: { kind: "work" },
      },
    ]);
    expect(climb(spent(), 0, NO_RUNG, REFUSED)).toEqual([
      {
        type: "StreamParked",
        reason: "attempts_exhausted",
        detail: "The gate tests failed.",
        causeLiesIn: { kind: "work" },
      },
    ]);
    expect(climb(spent({ allSealed: true }), 0, NO_RUNG, CLASHED)).toEqual([
      {
        type: "StreamParked",
        reason: "attempts_exhausted",
        detail: "The stream changes the same lines as a commit that entered the trunk first.",
        causeLiesIn: { kind: "work" },
      },
    ]);
    expect(climb(spent({ reviewRound: 2, allSealed: true }), 0, NO_RUNG, SENT_BACK)).toEqual([
      {
        type: "StreamParked",
        reason: "review_not_converging",
        detail: `The review still finds problems. The first one: ${FINDING.problem}`,
        causeLiesIn: { kind: "work" },
      },
    ]);
  });

  it("takes no rung once the stream spent what it may, and says so instead of saying that nothing is left", () => {
    const budget = 50_000_000;
    for (const tried of [progress(), spent(), spent({ diagnosis: { kind: "missing" }, rescued: true })]) {
      expect(climb(tried, budget - 1, EVERY_RUNG, REFUSED)).not.toMatchObject([{ type: "StreamParked" }]);
      expect(climb(tried, budget, EVERY_RUNG, REFUSED)).toMatchObject([
        { type: "StreamParked", reason: "budget_exhausted" },
      ]);
    }
    expect(climb(spent(), budget, NO_RUNG, REFUSED)).toMatchObject([{ reason: "attempts_exhausted" }]);
  });
});
