import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { type Policy, PolicySchema } from "../policy/policy.ts";
import { plan, policy, TEST_POLICY } from "../testing/arbitraries.ts";
import { answers, apply, lastState, type Turn, walk } from "../testing/walk.ts";
import { decide } from "./decide.ts";
import type { Effect } from "./effects.ts";
import { effectsOf } from "./effects.ts";
import { evolve } from "./evolve.ts";
import { CommitIdSchema, PlanSchema } from "./plan.ts";
import { NO_USAGE } from "./run.ts";
import { ABSENT, isInFlight, isOver, type StreamStatus } from "./state.ts";

const choices = fc.array(fc.nat(), { maxLength: 80 });

/** The same policy with money to spare, for properties that are not about the budget. */
const generous = (limits: Policy) => PolicySchema.parse({ ...limits, budget: { streamUsd: 1_000 } });

describe("a stream, whatever is asked of it and in whatever order", () => {
  it("never reaches an inconsistent state", async () => {
    await fc.assert(
      fc.property(plan, policy, choices, (steps, limits, picks) => {
        for (const turn of walk(steps, limits, picks, true)) {
          expect(turn.after.status).not.toBe("inconsistent");
        }
      }),
    );
  });

  it("never makes more attempts at a step than the policy allows", async () => {
    await fc.assert(
      fc.property(plan, policy, choices, (steps, limits, picks) => {
        for (const { after } of walk(steps, limits, picks, true)) {
          if ("attempt" in after) expect(after.attempt).toBeLessThanOrEqual(limits.maxAttemptsPerStep);
        }
      }),
    );
  });

  it("refuses the same command when it arrives a second time, and stays as it was", async () => {
    await fc.assert(
      fc.property(plan, policy, choices, (steps, limits, picks) => {
        for (const turn of walk(steps, limits, picks, true)) {
          if (turn.events.length === 0) continue;
          const again = apply(turn.after, turn.command, limits);
          expect(again.events).toEqual([]);
          expect(again.after).toEqual(turn.after);
        }
      }),
    );
  });

  it("stays over once it is merged or parked", async () => {
    await fc.assert(
      fc.property(plan, policy, choices, (steps, limits, picks) => {
        let over = false;
        for (const turn of walk(steps, limits, picks, true)) {
          if (over) expect(turn.events).toEqual([]);
          over = over || isOver(turn.after);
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
        const alwaysTheFirstAnswer = Array.from({ length: steps.length * 4 + 1 }, () => 0);
        const turns = walk(steps, generous(limits), alwaysTheFirstAnswer, false);
        const sealed = turns.flatMap((turn) => turn.events).filter((event) => event.type === "StepSealed");
        expect(lastState(turns).status).toBe("merged");
        expect(sealed.map((event) => event.step)).toEqual(steps.map((_, index) => index));
      }),
    );
  });
});

describe("a stream whose effects answer anything", () => {
  it("always ends, merged or parked, once the surprises run out", async () => {
    await fc.assert(
      fc.property(plan, policy, fc.array(fc.nat(), { maxLength: 40 }), (steps, limits, surprises) => {
        const enoughToFinish = Array.from({ length: steps.length * 4 + 3 }, () => 0);
        const turns = walk(steps, limits, [...surprises, ...enoughToFinish], false);
        expect(["merged", "parked"]).toContain(lastState(turns).status);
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

/** The one effect a stream in flight is waiting for. */
const AWAITED: Partial<Record<StreamStatus, Effect["kind"]>> = {
  running: "ExecuteRun",
  verifying: "RunGates",
  sealing: "SealStep",
  integrating: "Integrate",
  reverifying: "RunGates",
};

/** The effects still waiting for an answer after a turn: a report answers the oldest one. */
function stillPending(pending: readonly Effect[], turn: Turn): Effect[] {
  const answered = turn.events.length > 0 && turn.command.type.startsWith("Report");
  let state = turn.before;
  let next = answered ? pending.slice(1) : [...pending];
  for (const event of turn.events) {
    state = evolve(state, event);
    next = [...next, ...effectsOf(state, event)];
  }
  return next;
}

describe("the effects of a stream", () => {
  it("are exactly one while it is in flight, of the kind it waits for, and none otherwise", async () => {
    await fc.assert(
      fc.property(plan, policy, choices, (steps, limits, picks) => {
        let pending: Effect[] = [];
        for (const turn of walk(steps, limits, picks, true)) {
          pending = stillPending(pending, turn);
          const awaited = AWAITED[turn.after.status];
          expect(pending.map((effect) => effect.kind)).toEqual(awaited ? [awaited] : []);
          expect(isInFlight(turn.after)).toBe(awaited !== undefined);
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
  const running = apply(planned, { type: "StartStep" }, TEST_POLICY).after;

  it("a plan when it already has one", () => {
    const decision = decide(planned, { type: "PlanStream", intent: "another", plan: onePlan }, TEST_POLICY);
    expect(decision).toEqual({ ok: false, refusal: { reason: "already_planned", status: "ready" } });
  });

  it("a start when it is not ready", () => {
    expect(decide(running, { type: "StartStep" }, TEST_POLICY)).toEqual({
      ok: false,
      refusal: { reason: "unexpected_command", status: "running" },
    });
    expect(decide(ABSENT, { type: "StartStep" }, TEST_POLICY).ok).toBe(false);
  });

  it("the report of another attempt or of another step", () => {
    const outcome = { kind: "succeeded", summary: "done" } as const;
    const stale = { ok: false, refusal: { reason: "stale_report", status: "running" } };
    const report = { type: "ReportRun", outcome, usage: NO_USAGE } as const;
    expect(decide(running, { ...report, step: 0, attempt: 2 }, TEST_POLICY)).toEqual(stale);
    expect(decide(running, { ...report, step: 1, attempt: 1 }, TEST_POLICY)).toEqual(stale);
  });

  it("a report it is not waiting for", () => {
    expect(decide(running, { type: "ReportSeal", step: 0, commit }, TEST_POLICY).ok).toBe(false);
    expect(
      decide(running, { type: "ReportIntegration", outcome: { kind: "merged", commit } }, TEST_POLICY).ok,
    ).toBe(false);
    expect(
      decide(planned, { type: "ReportGates", purpose: "step", outcome: { kind: "passed" } }, TEST_POLICY).ok,
    ).toBe(false);
  });
});

describe("a failing step", () => {
  const onePlan = PlanSchema.parse([{ title: "Add the file", instructions: "Write it." }]);
  const failRun = (state: typeof ABSENT, attempt: number) =>
    apply(
      state,
      { type: "ReportRun", step: 0, attempt, outcome: { kind: "failed", why: "no" }, usage: NO_USAGE },
      TEST_POLICY,
    );

  it("gets a second attempt, and parks the stream when that one fails too", () => {
    const planned = apply(
      ABSENT,
      { type: "PlanStream", intent: "a request", plan: onePlan },
      TEST_POLICY,
    ).after;
    const first = failRun(apply(planned, { type: "StartStep" }, TEST_POLICY).after, 1);
    expect(first.events.map((event) => event.type)).toEqual(["RunFailed", "StepRetryGranted"]);
    expect(first.after).toMatchObject({ status: "ready", step: 0, attempt: 2 });

    const second = failRun(apply(first.after, { type: "StartStep" }, TEST_POLICY).after, 2);
    expect(second.events.map((event) => event.type)).toEqual(["RunFailed", "StreamParked"]);
    expect(second.after).toEqual({ status: "parked", reason: "attempts_exhausted", detail: "no" });
  });
});
