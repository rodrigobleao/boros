import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { type Policy, PolicySchema } from "../policy/policy.ts";
import { plan, policy, TEST_POLICY } from "../testing/arbitraries.ts";
import { answers, apply, askOf, lastState, type Turn, walk } from "../testing/walk.ts";
import type { StreamCommand } from "./commands.ts";
import { decide } from "./decide.ts";
import type { AskedEffect, Effect } from "./effects.ts";
import { effectsAfter, effectsOf } from "./effects.ts";
import { evolve } from "./evolve.ts";
import { CommitIdSchema, PlanSchema } from "./plan.ts";
import { NO_USAGE } from "./run.ts";
import { ABSENT, isInFlight, isOver, type StreamStatus } from "./state.ts";

const choices = fc.array(fc.nat(), { maxLength: 120, size: "max" });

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

  it("never makes more attempts at a step than the policy allows, plus one by the rescue when there is one", async () => {
    await fc.assert(
      fc.property(plan, policy, choices, (steps, limits, picks) => {
        const most = limits.maxAttemptsPerStep + (limits.routes.rescue ? 1 : 0);
        for (const { after } of walk(steps, limits, picks, true)) {
          if ("attempt" in after) expect(after.attempt).toBeLessThanOrEqual(most);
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

  it("takes a report once: one that it accepted is refused at every later moment", async () => {
    await fc.assert(
      fc.property(plan, policy, choices, (steps, limits, picks) => {
        const accepted: StreamCommand[] = [];
        for (const turn of walk(steps, limits, picks, true)) {
          if (turn.events.length > 0 && "ask" in turn.command) accepted.push(turn.command);
          for (const earlier of accepted) expect(apply(turn.after, earlier, limits).events).toEqual([]);
        }
      }),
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
        // Four turns for each step, then the look at the change, a review if the policy wants one, and the trunk.
        const alwaysTheFirstAnswer = Array.from({ length: steps.length * 4 + 4 }, () => 0);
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
        const enoughToFinish = Array.from({ length: steps.length * 4 + 8 }, () => 0);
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
  planning: "PlanWork",
  running: "ExecuteRun",
  verifying: "RunGates",
  sealing: "SealStep",
  assessing: "AssessChange",
  reviewing: "ReviewChange",
  integrating: "Integrate",
  reverifying: "RunGates",
};

/** The effects of a decision that the stream waits to hear of. An announcement is not one of them. */
function askedAfter(turn: Turn): AskedEffect[] {
  return effectsAfter(turn.before, turn.events).effects.flatMap((effect) =>
    "ask" in effect ? [effect] : [],
  );
}

/** The effects still waiting for an answer after a turn: a report answers the oldest one. */
function stillPending(pending: readonly AskedEffect[], turn: Turn): AskedEffect[] {
  const answered = turn.events.length > 0 && turn.command.type.startsWith("Report");
  const waiting = answered ? pending.slice(1) : [...pending];
  return [...waiting, ...askedAfter(turn)];
}

describe("the effects of a stream", () => {
  it("are exactly one while it is in flight, of the kind it waits for, and none otherwise", async () => {
    await fc.assert(
      fc.property(plan, policy, choices, (steps, limits, picks) => {
        let pending: AskedEffect[] = [];
        for (const turn of walk(steps, limits, picks, true)) {
          pending = stillPending(pending, turn);
          const awaited = AWAITED[turn.after.status];
          expect(pending.map((effect) => effect.kind)).toEqual(awaited ? [awaited] : []);
          expect(isInFlight(turn.after)).toBe(awaited !== undefined);
        }
      }),
    );
  });

  it("each carry a number that no earlier one had, and it is the one the stream waits on", async () => {
    await fc.assert(
      fc.property(plan, policy, choices, (steps, limits, picks) => {
        let last = 0;
        for (const turn of walk(steps, limits, picks, true)) {
          for (const effect of askedAfter(turn)) {
            expect(effect.ask).toBeGreaterThan(last);
            expect(effect.ask).toBe(askOf(turn.after));
            last = effect.ask;
          }
        }
      }),
    );
  });
});

/** How the decision of a turn says the stream ended, when it says so. */
function announcedIn(turn: Turn): string[] {
  const { effects } = effectsAfter(turn.before, turn.events);
  return effects.flatMap((effect) => (effect.kind === "Announce" ? [effect.ending] : []));
}

describe("the end of a stream", () => {
  it("is announced once, in the decision that ends it, as merged or as parked", async () => {
    await fc.assert(
      fc.property(plan, policy, choices, (steps, limits, picks) => {
        for (const turn of walk(steps, limits, picks, true)) {
          const endsHere = !isOver(turn.before) && isOver(turn.after);
          expect(announcedIn(turn)).toEqual(endsHere ? [turn.after.status] : []);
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
    expect(decide(ABSENT, { type: "StartWork" }, TEST_POLICY).ok).toBe(false);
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
    expect(decide(running, { type: "ReportSeal", ask, commit }, TEST_POLICY).ok).toBe(false);
    expect(decide(running, { type: "ReportIntegration", ask, outcome: merged }, TEST_POLICY).ok).toBe(false);
    expect(decide(running, { type: "ReportGates", ask, outcome: passed }, TEST_POLICY).ok).toBe(false);
  });

  it("to go on when what it waits for cannot be carried out: it is parked, and says why", () => {
    const failure = { type: "ReportEffectFailure", ask: askOf(running), why: "the disk is full" } as const;
    const turn = apply(running, failure, TEST_POLICY);
    expect(turn.events).toEqual([
      { type: "StreamParked", reason: "effect_failed", detail: "the disk is full" },
    ]);
    expect(turn.after).toEqual({ status: "parked", reason: "effect_failed", detail: "the disk is full" });
  });

  it("any report while it waits for nothing", () => {
    const passed = { kind: "passed" } as const;
    expect(decide(planned, { type: "ReportGates", ask: 1, outcome: passed }, TEST_POLICY).ok).toBe(false);
    expect(decide(planned, { type: "ReportEffectFailure", ask: 1, why: "late" }, TEST_POLICY).ok).toBe(false);
  });
});

describe("a failing step", () => {
  const onePlan = PlanSchema.parse([{ title: "Add the file", instructions: "Write it." }]);
  const failRun = (state: typeof ABSENT) =>
    apply(
      state,
      { type: "ReportRun", ask: askOf(state), outcome: { kind: "failed", why: "no" }, usage: NO_USAGE },
      TEST_POLICY,
    );

  it("gets a second attempt, and parks the stream when that one fails too", () => {
    const planned = apply(
      ABSENT,
      { type: "PlanStream", intent: "a request", plan: onePlan },
      TEST_POLICY,
    ).after;
    const first = failRun(apply(planned, { type: "StartWork" }, TEST_POLICY).after);
    expect(first.events.map((event) => event.type)).toEqual(["RunFailed", "StepRetryGranted"]);
    expect(first.after).toMatchObject({ status: "ready", step: 0, attempt: 2 });

    const second = failRun(apply(first.after, { type: "StartWork" }, TEST_POLICY).after);
    expect(second.events.map((event) => event.type)).toEqual(["RunFailed", "StreamParked"]);
    expect(second.after).toEqual({ status: "parked", reason: "attempts_exhausted", detail: "no" });
  });
});
