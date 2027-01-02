import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { decide } from "../decide/decide.ts";
import { effectsOf } from "../effects/effects.ts";
import { evolve } from "../evolve/evolve.ts";
import { CommitIdSchema, type ParkReason, PlanSchema } from "../plan/plan.ts";
import { NO_USAGE } from "../plan/run.ts";
import { type Policy, PolicySchema } from "../policy/policy.ts";
import type { StreamCommand } from "../state/commands.ts";
import { ABSENT, isInFlight, isOver, type StreamState } from "../state/state.ts";
import {
  carryingEveryPlanWhole,
  NO_REPLAN_POLICY,
  plan,
  policy,
  policyWithLadderSoonAtItsEnd,
  TEST_POLICY,
  withDefaultRules,
} from "../testing/arbitraries.ts";
import { isToldBesideWork, leaveOutUrgency } from "../testing/asked-by-nothing.ts";
import { leaveOutTrunkCompared } from "../testing/trunk-comparisons.ts";
import { answers, apply, askOf, lastState, type Turn, usageAt, walk } from "../testing/walk.ts";

const choices = fc.array(fc.nat(), { maxLength: 120, size: "max" });
const ENOUGH_WALKS_TO_END_A_LADDER = { numRuns: 300 };

const REASON_OF_A_PARK_ON_TOP_OF_ANOTHER: Partial<Record<StreamCommand["type"], ParkReason>> = {
  CancelStream: "cancelled",
  AfterEnded: "after_ended",
};

const leaveOutWhatIsToldBeside = (state: StreamState) => leaveOutTrunkCompared(leaveOutUrgency(state));

function expectMoveOfParkedStream({ before, command, after }: Turn): void {
  expect(before.status).toBe("parked");
  const reason = REASON_OF_A_PARK_ON_TOP_OF_ANOTHER[command.type];
  if (reason !== undefined) expect(after).toMatchObject({ status: "parked", reason });
  else if (command.type === "ReplaceAfter" || isToldBesideWork(command))
    expect(leaveOutWhatIsToldBeside(after)).toStrictEqual(leaveOutWhatIsToldBeside(before));
  else expect(["ResumeStream", "AuthorizeStream"]).toContain(command.type);
}

const TOLD_THE_SAME_AGAIN: ReadonlySet<StreamCommand["type"]> = new Set([
  "AfterEnded",
  "ReplaceAfter",
  "RecordProcessesEnded",
  "RecordChecksSent",
  "RecordChecksToldStuck",
  "RecordStuckChecksWentOn",
  "RecordWorkStartLost",
]);

const TURNS_OF_A_STEP_THAT_AN_ANALYST_LETS_GO_ON = 6;

/**
 * The same policy with its rules of risk and its size of a large change fixed at the default ones: a
 * few lines of text are then T0, which every owner lets into the trunk by itself.
 */
function lettingTextIn(limits: Policy): Policy {
  const { largeChangeLines } = TEST_POLICY.risk;
  return PolicySchema.parse({ ...limits, risk: { ...withDefaultRules(limits).risk, largeChangeLines } });
}

describe("a stream, whatever is asked of it and in whatever order", () => {
  it("never reaches an inconsistent state", async () => {
    await fc.assert(
      fc.property(plan, policyWithLadderSoonAtItsEnd, choices, (steps, limits, picks) => {
        for (const turn of walk(steps, limits, picks, true)) {
          expect(turn.after.status).not.toBe("inconsistent");
        }
      }),
      ENOUGH_WALKS_TO_END_A_LADDER,
    );
  });

  it("never makes more attempts at a step than the policy allows, plus one by the rescue and one by each contender when there are any", async () => {
    await fc.assert(
      fc.property(plan, policyWithLadderSoonAtItsEnd, choices, (steps, limits, picks) => {
        const { rescue, compete } = limits.routes;
        const most = limits.maxAttemptsPerStep + (rescue ? 1 : 0) + compete.length;
        for (const { after } of walk(steps, limits, picks, true)) {
          if ("attempt" in after) expect(after.attempt).toBeLessThanOrEqual(most);
        }
      }),
      ENOUGH_WALKS_TO_END_A_LADDER,
    );
  });

  it("stays as it was when the same command arrives a second time, and refuses it, but for the end of a stream it was to come after, another name for one, what it left running and that its checks were sent", async () => {
    await fc.assert(
      fc.property(plan, policy, choices, (steps, limits, picks) => {
        for (const turn of walk(steps, limits, picks, true)) {
          if (turn.events.length === 0) continue;
          const again = apply(turn.after, turn.command, limits);
          expect(again.events).toEqual(TOLD_THE_SAME_AGAIN.has(turn.command.type) ? turn.events : []);
          expect(again.after).toEqual(turn.after);
        }
      }),
    );
  });

  it("takes a report once: one that it accepted is refused at every later moment", async () => {
    await fc.assert(
      fc.property(plan, policyWithLadderSoonAtItsEnd, choices, (steps, limits, picks) => {
        const accepted: StreamCommand[] = [];
        for (const { command, events, after } of walk(steps, limits, picks, true)) {
          if (events.length > 0 && "ask" in command && !isToldBesideWork(command)) accepted.push(command);
          for (const earlier of accepted) expect(apply(after, earlier, limits).events).toEqual([]);
        }
      }),
      ENOUGH_WALKS_TO_END_A_LADDER,
    );
  });

  it("takes no report while it waits for nothing", async () => {
    await fc.assert(
      fc.property(plan, policy, choices, (steps, limits, picks) => {
        for (const turn of walk(steps, limits, picks, true)) {
          if (!isInFlight(turn.before) && "ask" in turn.command) expect(turn.events).toEqual([]);
        }
      }),
    );
  });

  it("never moves again once it is merged, and once parked moves only when it is taken up again", async () => {
    await fc.assert(
      fc.property(plan, policy, choices, (steps, limits, picks) => {
        for (const turn of walk(steps, limits, picks, true)) {
          const endedForGood = turn.before.status === "merged" || turn.before.status === "divided";
          if (!isOver(turn.before) || endedForGood || turn.events.length === 0) continue;
          expectMoveOfParkedStream(turn);
        }
      }),
    );
  });

  it("stays in the trunk once it is merged, and is told only what the checks said of the trunk after it and what it left running", async () => {
    await fc.assert(
      fc.property(plan, policy, choices, (steps, limits, picks) => {
        for (const turn of walk(steps, limits, picks, true)) {
          if (turn.before.status !== "merged" || turn.events.length === 0) continue;
          expect(["ReportTrunk", "RecordProcessesEnded", "RecordWorkStartLost"]).toContain(turn.command.type);
          expect(turn.after).toMatchObject({ status: "merged", commit: turn.before.commit });
        }
      }),
    );
  });

  it("asks for exactly one run for each run it starts", async () => {
    await fc.assert(
      fc.property(plan, policy, choices, (steps, limits, picks) => {
        for (const turn of walk(steps, limits, picks, true)) {
          let state = turn.before;
          for (const event of turn.events) {
            state = evolve(state, event);
            const runs = effectsOf(state, event).filter((effect) => effect.kind === "ExecuteRun");
            expect(runs).toHaveLength(event.type === "RunStarted" ? 1 : 0);
          }
        }
      }),
    );
  });
});

describe("a stream whose effects always succeed", () => {
  it("is merged, with one commit sealed for each step of its plan", async () => {
    await fc.assert(
      fc.property(plan, policy, (steps, limits) => {
        // Four turns for each step, then the look at the change, a review if the policy wants one, and the trunk.
        const alwaysTheFirstAnswer = Array.from({ length: steps.length * 4 + 4 }, () => 0);
        const whole = carryingEveryPlanWhole(lettingTextIn(limits));
        const turns = walk(steps, whole, alwaysTheFirstAnswer, false);
        const sealed = turns.flatMap((turn) => turn.events).filter((event) => event.type === "StepSealed");
        expect(lastState(turns).status).toBe("merged");
        expect(sealed.map((event) => event.step)).toEqual(steps.map((_, index) => index));
      }),
    );
  });
});

describe("a stream whose effects answer anything", () => {
  it("always ends, merged, divided or parked, once the surprises run out", async () => {
    await fc.assert(
      fc.property(plan, policy, fc.array(fc.nat(), { maxLength: 40 }), (steps, limits, surprises) => {
        const enoughToFinish = Array.from(
          { length: steps.length * TURNS_OF_A_STEP_THAT_AN_ANALYST_LETS_GO_ON + 8 },
          () => 0,
        );
        const turns = walk(steps, limits, [...surprises, ...enoughToFinish], false);
        expect(["merged", "divided", "parked"]).toContain(lastState(turns).status);
      }),
    );
  });

  it("always has an answer to wait for while it is not over", async () => {
    await fc.assert(
      fc.property(plan, policy, choices, (steps, limits, picks) => {
        for (const { after } of walk(steps, limits, picks, false)) {
          if (!isOver(after)) expect(answers(after, 0).length).toBeGreaterThan(0);
        }
      }),
    );
  });
});

describe("a stream refuses", () => {
  const onePlan = PlanSchema.parse([{ title: "Add the file", instructions: "Write it." }]);
  const commit = CommitIdSchema.parse("a".repeat(40));
  const planned = apply(
    ABSENT,
    { type: "PlanStream", intent: "a request", plan: onePlan },
    TEST_POLICY,
  ).after;
  const running = apply(planned, { type: "StartWork" }, TEST_POLICY).after;

  it("a plan when it already has one", () => {
    const decision = decide(planned, { type: "PlanStream", intent: "another", plan: onePlan }, TEST_POLICY);
    expect(decision).toEqual({ ok: false, refusal: { reason: "already_planned", status: "ready" } });
  });

  it("a start when it is not ready", () => {
    expect(decide(running, { type: "StartWork" }, TEST_POLICY)).toEqual({
      ok: false,
      refusal: { reason: "unexpected_command", status: "running" },
    });
    expect(decide(ABSENT, { type: "StartWork" }, TEST_POLICY)).toEqual({
      ok: false,
      refusal: { reason: "unexpected_command", status: "absent" },
    });
  });

  it("the report of an ask other than the one it waits on", () => {
    const outcome = { kind: "succeeded", summary: "done" } as const;
    const stale = { ok: false, refusal: { reason: "stale_report", status: "running" } };
    const report = { type: "ReportRun", outcome, usage: NO_USAGE } as const;
    expect(decide(running, { ...report, ask: askOf(running) + 1 }, TEST_POLICY)).toEqual(stale);
    expect(decide(running, { ...report, ask: askOf(running) }, TEST_POLICY).ok).toBe(true);
  });

  it("a report of another kind than the one it waits for", () => {
    const ask = askOf(running);
    const merged = { kind: "merged", commit } as const;
    const passed = { kind: "passed" } as const;
    const stale = { ok: false, refusal: { reason: "stale_report", status: "running" } };
    expect(decide(running, { type: "ReportSeal", ask, commit }, TEST_POLICY)).toEqual(stale);
    expect(decide(running, { type: "ReportIntegration", ask, outcome: merged }, TEST_POLICY)).toEqual(stale);
    expect(decide(running, { type: "ReportGates", ask, outcome: passed }, TEST_POLICY)).toEqual(stale);
  });

  it("to go on when what it waits for cannot be carried out: it is parked, and says why", () => {
    const failure = { type: "ReportEffectFailure", ask: askOf(running), why: "the disk is full" } as const;
    const turn = apply(running, failure, TEST_POLICY);
    expect(turn.events).toEqual([
      { type: "StreamParked", reason: "effect_failed", detail: "the disk is full" },
    ]);
    expect(turn.after).toEqual({
      status: "parked",
      reason: "effect_failed",
      detail: "the disk is full",
      at: running,
    });
  });

  it("any report while it waits for nothing", () => {
    const passed = { kind: "passed" } as const;
    const stale = { ok: false, refusal: { reason: "stale_report", status: "ready" } };
    expect(decide(planned, { type: "ReportGates", ask: 1, outcome: passed }, TEST_POLICY)).toEqual(stale);
    expect(decide(planned, { type: "ReportEffectFailure", ask: 1, why: "late" }, TEST_POLICY)).toEqual(stale);
  });
});

describe("a failing step", () => {
  const onePlan = PlanSchema.parse([{ title: "Add the file", instructions: "Write it." }]);
  const failRun = (state: typeof ABSENT) =>
    apply(
      state,
      { type: "ReportRun", ask: askOf(state), outcome: { kind: "failed", why: "no" }, usage: usageAt(1) },
      NO_REPLAN_POLICY,
    );

  it("gets a second attempt, and has an analyst asked when that one fails too, which parks the stream when it says stop", () => {
    const planned = apply(
      ABSENT,
      { type: "PlanStream", intent: "a request", plan: onePlan },
      NO_REPLAN_POLICY,
    ).after;
    const first = failRun(apply(planned, { type: "StartWork" }, NO_REPLAN_POLICY).after);
    expect(first.events.map((event) => event.type)).toEqual(["RunFailed", "StepRetryGranted"]);
    expect(first.after).toMatchObject({ status: "ready", step: 0, attempt: 2 });

    const second = failRun(apply(first.after, { type: "StartWork" }, NO_REPLAN_POLICY).after);
    expect(second.events.map((event) => event.type)).toEqual(["RunFailed", "AnalystAskedAtLadderEnd"]);
    const why = "The file is made by another program.";
    const outcome = { kind: "stop", why } as const;
    const said = { type: "ReportAnalysis", ask: askOf(second.after), outcome, usage: usageAt(1) } as const;
    expect(apply(second.after, said, NO_REPLAN_POLICY).after).toMatchObject({
      status: "parked",
      reason: "attempts_exhausted",
      detail: why,
      at: { status: "running", attempt: 2, feedback: { kind: "run_failed", why: "no" } },
    });
  });
});
