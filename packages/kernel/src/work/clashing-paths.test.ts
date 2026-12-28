import { describe, expect, it } from "vitest";
import { PolicySchema } from "../policy/policy.ts";
import { TEST_POLICY } from "../testing/arbitraries.ts";
import { approved, clashed, effectsOfTurn, resume, reviewing, start, told } from "../testing/telling.ts";
import type { Clashing } from "./clashing-paths.ts";
import { StreamEventSchema } from "./events.ts";
import { evolve } from "./evolve.ts";

const TWO_OF_THREE: Clashing = { count: 3, paths: ["src/orders.ts", "docs/orders.md"] };
const NONE_NAMEABLE: Clashing = { count: 1, paths: [] };

const ONE_TRY = PolicySchema.parse({ ...TEST_POLICY, maxAttemptsPerStep: 1 });
const ONE_TRY_AND_RESCUE = PolicySchema.parse({
  ...ONE_TRY,
  routes: { ...ONE_TRY.routes, rescue: { runtime: "scripted", model: "large" } },
});

const clashedIn = (clashing: Clashing) => ({ ...clashed, outcome: { kind: "conflict", clashing } });

const integrating = (limits = TEST_POLICY) => told(limits, reviewing(limits), approved).after;

describe("the retry that a clash grants", () => {
  it.each([
    { said: "the first paths and how many there were", clashing: TWO_OF_THREE },
    { said: "a count and no path that could be named", clashing: NONE_NAMEABLE },
  ])("keeps what the trunk reported, when that is $said", ({ clashing }) => {
    expect(told(TEST_POLICY, integrating(), clashedIn(clashing)).events).toStrictEqual([
      {
        type: "StepRetryGranted",
        step: 0,
        attempt: 2,
        feedback: { kind: "conflict", clashing },
        rescue: false,
        clean: false,
        newSession: false,
      },
    ]);
  });

  it("keeps the paths also when it hands the step to the rescue", () => {
    expect(told(ONE_TRY_AND_RESCUE, integrating(ONE_TRY_AND_RESCUE), clashedIn(TWO_OF_THREE)).events).toEqual(
      [
        {
          type: "StepRetryGranted",
          step: 0,
          attempt: 2,
          feedback: { kind: "conflict", clashing: { count: 3, paths: ["src/orders.ts", "docs/orders.md"] } },
          rescue: true,
          clean: false,
          newSession: true,
        },
      ],
    );
  });

  it("says nothing of paths when the trunk reported none", () => {
    expect(told(TEST_POLICY, integrating(), clashed).events).toStrictEqual([
      {
        type: "StepRetryGranted",
        step: 0,
        attempt: 2,
        feedback: { kind: "conflict" },
        rescue: false,
        clean: false,
        newSession: false,
      },
    ]);
  });

  it("gives the paths to the state of the stream and to the run that settles the clash", () => {
    const granted = told(TEST_POLICY, integrating(), clashedIn(TWO_OF_THREE));
    const feedback = { kind: "conflict", clashing: TWO_OF_THREE };
    expect(granted.after).toMatchObject({ status: "ready", feedback });
    expect(effectsOfTurn(told(TEST_POLICY, granted.after, start))).toMatchObject([
      { kind: "ExecuteRun", continues: { feedback, interrupted: false } },
    ]);
  });
});

describe("a clash that parks its stream", () => {
  it("says what it said before clashes had paths, and records none", () => {
    const parked = told(ONE_TRY, integrating(ONE_TRY), clashedIn(TWO_OF_THREE));
    expect(parked.events).toStrictEqual([
      {
        type: "StreamParked",
        reason: "attempts_exhausted",
        detail: "The stream changes the same lines as a commit that entered the trunk first.",
        causeLiesIn: { kind: "work" },
      },
    ]);
    const resumed = told(ONE_TRY, parked.after, resume).after;
    expect("feedback" in resumed && resumed.feedback).toStrictEqual({ kind: "conflict" });
  });
});

describe("a clash recorded before clashes had paths", () => {
  const recorded = { type: "StepRetryGranted", step: 0, attempt: 2, feedback: { kind: "conflict" } };

  it("reads with no field more than it was written with", () => {
    expect(StreamEventSchema.parse(recorded)).toStrictEqual({
      ...recorded,
      rescue: false,
      clean: false,
      newSession: false,
    });
  });

  it("folds to the state it folded to, in which the clash says no path", () => {
    const before = integrating();
    if (before.status !== "integrating") throw new Error(before.status);
    const after = evolve(before, StreamEventSchema.parse(recorded));
    expect(after).toMatchObject({ status: "ready", step: 0, attempt: 2, session: before.session });
    expect("feedback" in after && after.feedback).toStrictEqual({ kind: "conflict" });
  });
});
