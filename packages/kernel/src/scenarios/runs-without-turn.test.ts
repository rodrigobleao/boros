import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { NO_USAGE } from "../plan/run.ts";
import { type Policy, PolicySchema } from "../policy/policy.ts";
import type { StreamState } from "../state/state.ts";
import { NO_REPLAN_POLICY, plan, policy, TEST_POLICY } from "../testing/arbitraries.ts";
import {
  costingMicroUsd,
  policyWithForecastOfOneDollar,
  SPENT_PAST_FORECAST_OF_TWO_STEPS_MICRO_USD,
} from "../testing/past-forecast.ts";
import {
  cancel,
  effectsOfTurn,
  gaveUp,
  ONE_STEP,
  passed,
  planned,
  plannedAs,
  ran,
  refusedByGate,
  refusedForGood,
  resume,
  saidReplan,
  sealed,
  start,
  TWO_STEPS,
  told,
} from "../testing/telling.ts";
import { instantAt, type Turn, walk } from "../testing/walk.ts";

const choices = fc.array(fc.nat(), { maxLength: 120, size: "max" });

const WHY = "The session could not start.";
const noTurn = {
  type: "ReportRun",
  ask: 0,
  outcome: { kind: "failed", why: WHY },
  usage: NO_USAGE,
  session: "never-spoke",
};
const putOff = {
  type: "ReportRun",
  ask: 0,
  outcome: { kind: "postponed", until: instantAt(0), why: "out of quota" },
  usage: NO_USAGE,
};

function typesOf(turn: Turn): string[] {
  return turn.events.map((event) => event.type);
}

function startedRunsWithoutTurn(count: number): object[] {
  return Array.from({ length: count }, () => [start, noTurn]).flat();
}

function limitedTo(maxRunsWithoutTurn: number, limits: Policy = NO_REPLAN_POLICY): Policy {
  return PolicySchema.parse({ ...limits, maxRunsWithoutTurn });
}

function whereItStands(state: StreamState): StreamState {
  return state.status === "parked" ? state.at : state;
}

type SpentAttempt = { readonly step: number; readonly attempt: number };

function expectNoAttemptSpent({ before, events, after }: Turn): SpentAttempt | undefined {
  if (events[0]?.type !== "RunWithoutTurn" || before.status !== "running") return undefined;
  const { step, attempt, feedback, interrupted, startsClean } = before;
  const kept = { step, attempt, feedback, interrupted, startsClean };
  expect(whereItStands(after)).toMatchObject({ status: "ready", hold: undefined, session: undefined });
  expect(whereItStands(after)).toMatchObject(kept);
  return { step, attempt };
}

describe("a run that ended with no turn and no answer", () => {
  it("the attempts of a step count only runs with at least one turn, until the step is planned again", async () => {
    let reached = 0;
    await fc.assert(
      fc.property(plan, policy, choices, (steps, limits, picks) => {
        let waiting: SpentAttempt | undefined;
        for (const turn of walk(steps, limits, picks, true)) {
          const { before, command, events } = turn;
          const triedNothing =
            before.status === "running" &&
            !before.isToldToGivePlace &&
            command.type === "ReportRun" &&
            command.outcome.kind === "failed" &&
            command.usage.turns === 0 &&
            events.length > 0;
          expect(events.some((event) => event.type === "RunWithoutTurn")).toBe(triedNothing);
          if (events.some((event) => event.type === "StreamReplanned")) waiting = undefined;
          const started = events.find((event) => event.type === "RunStarted");
          if (started && waiting) {
            expect(started).toMatchObject(waiting);
            const [run] = effectsOfTurn(turn);
            expect(run).toMatchObject({ kind: "ExecuteRun", ...waiting });
            expect(run).not.toHaveProperty("continues.session");
            waiting = undefined;
            reached += 1;
          }
          waiting = expectNoAttemptSpent(turn) ?? waiting;
        }
      }),
    );
    expect(reached).toBeGreaterThan(0);
  });

  it("goes back to wait for a start as it was, without its session and with what it cost", () => {
    const retried = told(TEST_POLICY, planned(), start, { ...ran, session: "worker" }, ...refusedForGood);
    expect(retried.after).toMatchObject({ status: "ready", attempt: 2, session: "worker" });
    const running = told(TEST_POLICY, retried.after, start).after;
    const costly = { ...noTurn, usage: { ...NO_USAGE, costMicroUsd: 7 } };
    const turn = told(TEST_POLICY, running, costly);
    expect(turn.events).toEqual([
      { type: "RunWithoutTurn", step: 0, attempt: 2, usage: costly.usage, session: "never-spoke", why: WHY },
    ]);
    expect(turn.after).toStrictEqual({
      ...retried.after,
      ask: "ask" in running ? running.ask : undefined,
      spentMicroUsd: 7,
      session: undefined,
      runsWithoutTurnInARow: 1,
    });
  });

  it("spends an attempt when its turns are not known, when it had one, and when it answered", () => {
    const running = told(TEST_POLICY, planned(), start).after;
    const unknown = { ...noTurn, usage: { ...NO_USAGE, notKnown: true } };
    expect(typesOf(told(TEST_POLICY, running, unknown))).toEqual(["RunFailed", "StepRetryGranted"]);
    expect(typesOf(told(TEST_POLICY, running, gaveUp))).toEqual(["RunFailed", "StepRetryGranted"]);
    expect(typesOf(told(TEST_POLICY, running, ran))).toEqual(["RunSucceeded"]);
  });
});

const everyLimit = fc.integer({ min: 1, max: 10 });

describe("a step whose runs keep ending with no turn", () => {
  it("past the limit of runs with no turn, the cause of the park says so", async () => {
    await fc.assert(
      fc.property(everyLimit, policy, fc.nat(), fc.boolean(), (most, drawn, picked, refused) => {
        const roomy = { ...drawn, maxAttemptsPerStep: 2, budget: { streamUsd: 1_000 } };
        const limits = limitedTo(most, PolicySchema.parse(roomy));
        const refusals = Array(limits.gates.rerunsOnFailure + 1).fill(refusedByGate);
        const between = refused ? [start, ran, ...refusals] : [start, gaveUp];
        const earlier = startedRunsWithoutTurn(picked % most);
        const counting = told(limits, planned(limits), ...earlier, ...between).after;
        expect(counting).toMatchObject({ status: "ready", attempt: 2, runsWithoutTurnInARow: 0 });

        const oneShort = told(limits, counting, ...startedRunsWithoutTurn(most - 1)).after;
        expect(oneShort).toMatchObject({ status: "ready", attempt: 2, runsWithoutTurnInARow: most - 1 });
        const last = told(limits, oneShort, start, noTurn);
        expect(typesOf(last)).toEqual(["RunWithoutTurn", "StreamParked"]);
        expect(last.after).toMatchObject({
          status: "parked",
          reason: "runs_without_turn",
          detail: `Runs in a row that ended before the agent had a turn: ${most}. The last one said: ${WHY}`,
          at: { status: "ready", attempt: 2 },
        });
      }),
    );
  });

  it("is counted from none at every new step, new plan and run that had a turn, whatever is asked of the stream", async () => {
    const startsOver = new Set([
      "StreamPlanned",
      "RunSucceeded",
      "RunFailed",
      "StepSealed",
      "StreamReplanned",
    ]);
    await fc.assert(
      fc.property(plan, policy, choices, (steps, limits, picks) => {
        for (const { events, after } of walk(steps, limits, picks, true)) {
          if (!events.some((event) => startsOver.has(event.type))) continue;
          const stands = whereItStands(after);
          if ("runsWithoutTurnInARow" in stands) expect(stands.runsWithoutTurnInARow).toBe(0);
        }
      }),
    );
  });

  it("is counted from none in a new plan that an analyst asked for right after a run with no turn", () => {
    const limits = policyWithForecastOfOneDollar({ maxRunsWithoutTurn: 2 });
    const costly = costingMicroUsd(noTurn, SPENT_PAST_FORECAST_OF_TWO_STEPS_MICRO_USD);
    const asked = told(limits, planned(limits, TWO_STEPS), start, costly, start).after;
    expect(asked).toMatchObject({ status: "analyzing", runsWithoutTurnInARow: 1 });
    const replanned = told(limits, asked, saidReplan, plannedAs(ONE_STEP)).after;
    expect(replanned).toMatchObject({ status: "ready", runsWithoutTurnInARow: 0 });
  });

  it("keeps its count when a run is put off, and when it is stopped for another reason and taken up again", () => {
    const once = told(limitedTo(2), planned(), start, noTurn).after;
    const later = told(limitedTo(2), once, start, putOff, cancel, resume).after;
    expect(later).toMatchObject({ status: "ready", runsWithoutTurnInARow: 1 });
    expect(told(limitedTo(2), later, start, noTurn).after).toMatchObject({ reason: "runs_without_turn" });
  });

  it("says no more than an event holds when the last run said as much as it may", () => {
    const long = { ...noTurn, outcome: { kind: "failed", why: "x".repeat(500) } };
    const parked = told(limitedTo(1), planned(), start, long).after;
    const said = "Runs in a row that ended before the agent had a turn: 1. The last one said: ";
    expect(parked).toMatchObject({ detail: said.padEnd(500, "x") });
  });
});

describe("a stream parked because its runs had no turn, once it is taken up again", () => {
  const rescue = { runtime: "claude", model: "strongest" };
  const limits = limitedTo(
    2,
    PolicySchema.parse({ ...NO_REPLAN_POLICY, routes: { ...NO_REPLAN_POLICY.routes, rescue } }),
  );
  const rescued = told(limits, planned(limits, ONE_STEP), start, gaveUp, start, gaveUp).after;
  const parked = told(limits, rescued, ...startedRunsWithoutTurn(2)).after;

  it.each([
    ["by itself", [resume]],
    ["after it was cancelled too", [cancel, resume]],
  ])("has the count anew, and its attempts and rungs as they were, %s", (_, commands) => {
    expect(rescued).toMatchObject({ status: "ready", attempt: 3, rescued: true });
    expect(parked).toMatchObject({ status: "parked", reason: "runs_without_turn" });
    const again = told(limits, parked, ...commands).after;
    expect(again).toEqual({ ...rescued, ask: "ask" in again ? again.ask : undefined, session: undefined });
    expect(told(limits, again, ...startedRunsWithoutTurn(1)).after).toMatchObject({ status: "ready" });
    expect(told(limits, again, ...startedRunsWithoutTurn(2)).after).toEqual(
      expect.objectContaining({ status: "parked", reason: "runs_without_turn" }),
    );
  });

  it("goes on to the trunk when its next run does the work", () => {
    const done = told(limits, parked, resume, start, ran, passed, sealed).after;
    expect(done).toMatchObject({ status: "assessing" });
  });
});
