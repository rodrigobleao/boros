import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { type Policy, PolicySchema, streamBudgetMicroUsd } from "../policy/policy.ts";
import { choices, NO_REPLAN_POLICY, plan, policy, TEST_POLICY } from "../testing/arbitraries.ts";
import {
  effectsOfTurn,
  gaveUp,
  noPlan,
  ONE_STEP,
  outOfReach,
  passed,
  planned,
  plannedAs,
  ran,
  rejected,
  resume,
  reviewing,
  sealed,
  start,
  TWO_STEPS,
  told,
} from "../testing/telling.ts";
import { type Turn, walk } from "../testing/walk.ts";
import { StreamCommandSchema } from "./commands.ts";
import { StreamEventSchema } from "./events.ts";
import { FeedbackSchema } from "./run.ts";

const strongest = { runtime: "claude", model: "the-strongest" };
const another = { runtime: "claude", model: "another" };
const planner = { runtime: "claude", model: "the-planner" };

const EVERY_RUNG = PolicySchema.parse({
  ...TEST_POLICY,
  maxAttemptsPerStep: 3,
  routes: {
    ...TEST_POLICY.routes,
    diagnose: strongest,
    rescue: strongest,
    compete: [another],
    plan: planner,
  },
});
const EVERY_RUNG_BUT_REPLAN = PolicySchema.parse({ ...EVERY_RUNG, replan: { times: 0 } });

const WORDS = "only the commit message is left";
const OUT_OF_REACH = { kind: "out_of_reach", why: WORDS };
const PARKED = { type: "StreamParked", reason: "out_of_reach", detail: WORDS };

const ANOTHER_TRY: readonly string[] = ["StepRetryGranted", "DiagnosisStarted", "RunStarted"];

function eventExpectedAfter({ before, command, events }: Turn, limits: Policy): object | undefined {
  const isTaken = before.status === "running" && events.length > 0;
  if (!isTaken || command.type !== "ReportRun") return undefined;
  const { outcome, usage } = command;
  if (outcome.kind !== "out_of_reach") return undefined;
  if (before.allSealed || before.replans >= limits.replan.times) {
    return { type: "StreamParked", reason: "out_of_reach", detail: outcome.why };
  }
  if (before.spentMicroUsd + usage.costMicroUsd >= streamBudgetMicroUsd(limits)) {
    return { type: "StreamParked", reason: "budget_exhausted" };
  }
  return { type: "ReplanningStarted", step: before.step, feedback: outcome };
}

function typesUntilReplannedOrResumed(turns: readonly Turn[]): string[] {
  const types = turns.flatMap((turn) => turn.events.map((event) => event.type));
  const end = types.findIndex((type) => type === "StreamReplanned" || type === "StreamResumed");
  return end === -1 ? types : types.slice(0, end);
}

describe("a run whose only work left is outside what it may change", () => {
  it("never grants another attempt at the same step: what follows is a new plan or a park", async () => {
    const reached = new Set<string>();
    await fc.assert(
      fc.property(plan, policy, choices, (steps, limits, picks) => {
        const turns = walk(steps, limits, picks, true);
        turns.forEach((turn, index) => {
          const expected = eventExpectedAfter(turn, limits);
          expect(turn.events.some(({ type }) => type === "RunOutOfReach")).toBe(expected !== undefined);
          if (expected === undefined) return;
          expect(turn.events).toMatchObject([{ type: "RunOutOfReach" }, expected]);
          const types = typesUntilReplannedOrResumed(turns.slice(index));
          expect(types.filter((type) => ANOTHER_TRY.includes(type))).toEqual([]);
          reached.add(turn.after.status);
        });
      }),
    );
    expect([...reached].sort()).toEqual(["parked", "replanning"]);
  });

  it("goes straight to a new plan at its first attempt, past every other rung that the policy names", () => {
    const running = told(EVERY_RUNG, planned(EVERY_RUNG, TWO_STEPS), start, ran, passed, sealed, start).after;
    const report = { ...outOfReach, session: "worker", usage: { ...outOfReach.usage, costMicroUsd: 7 } };
    const turn = told(EVERY_RUNG, running, report);
    expect(turn.events).toEqual([
      { type: "RunOutOfReach", step: 1, attempt: 1, usage: report.usage, session: "worker", why: WORDS },
      { type: "ReplanningStarted", step: 1, feedback: OUT_OF_REACH, route: planner },
    ]);
    expect(turn.after).toMatchObject({
      status: "replanning",
      attempt: 1,
      spentMicroUsd: 7,
      session: "worker",
      failure: OUT_OF_REACH,
      feedback: OUT_OF_REACH,
      diagnosis: undefined,
      rescued: false,
    });
    expect(effectsOfTurn(turn)).toMatchObject([
      { kind: "ReplanWork", step: 1, route: planner, plan: TWO_STEPS, feedback: OUT_OF_REACH },
    ]);
  });

  it("parks the stream at once, with its words, when the new plans of the policy are spent", () => {
    const none = told(EVERY_RUNG_BUT_REPLAN, planned(EVERY_RUNG_BUT_REPLAN), start, outOfReach);
    expect(none.events).toMatchObject([{ type: "RunOutOfReach" }, PARKED]);

    const once = told(EVERY_RUNG, planned(EVERY_RUNG), start, outOfReach, plannedAs(ONE_STEP)).after;
    expect(once).toMatchObject({ status: "ready", replans: 1, feedback: undefined });
    const again = told(EVERY_RUNG, once, start, outOfReach);
    expect(again.events).toMatchObject([{ type: "RunOutOfReach" }, PARKED]);
  });

  it("parks the stream at once when every step is sealed and the run was repairing the change", () => {
    const repairing = told(EVERY_RUNG, reviewing(EVERY_RUNG), rejected, start);
    expect(repairing.after).toMatchObject({ status: "running", allSealed: true, replans: 0 });
    const turn = told(EVERY_RUNG, repairing.after, outOfReach);
    expect(turn.events).toMatchObject([{ type: "RunOutOfReach" }, PARKED]);
  });

  it("asks for no new plan once the stream spent what it may, and says its own reason when none was open", () => {
    const budgetOf = (limits: Policy) => PolicySchema.parse({ ...limits, budget: { streamUsd: 1 } });
    const costing = (costMicroUsd: number) => ({
      ...outOfReach,
      usage: { ...outOfReach.usage, costMicroUsd },
    });
    const open = budgetOf(TEST_POLICY);
    const within = told(open, planned(open), start, costing(999_999));
    expect(within.after).toMatchObject({ status: "replanning" });
    const spent = told(open, planned(open), start, costing(1_000_000));
    expect(spent.after).toMatchObject({ status: "parked", reason: "budget_exhausted" });
    const closed = budgetOf(NO_REPLAN_POLICY);
    const parked = told(closed, planned(closed), start, costing(1_000_000));
    expect(parked.after).toMatchObject({ status: "parked", reason: "out_of_reach", detail: WORDS });
  });

  it("parks the stream for its own reason when the new plan that it led to did not come", () => {
    const turn = told(EVERY_RUNG, planned(EVERY_RUNG), start, outOfReach, noPlan);
    expect(turn.events).toMatchObject([
      { type: "ReplanningFailed" },
      {
        type: "StreamParked",
        reason: "out_of_reach",
        detail: `A new plan of what was left was asked for, and none came. ${WORDS}`,
      },
    ]);
  });

  it("does the step again with every rung anew, told the words, when its owner takes the parked stream up", () => {
    const tired = told(NO_REPLAN_POLICY, planned(NO_REPLAN_POLICY), start, gaveUp, start, outOfReach).after;
    expect(tired).toMatchObject({ status: "parked", at: { status: "running", attempt: 2 } });
    const again = told(NO_REPLAN_POLICY, tired, resume).after;
    expect(again).toMatchObject({
      status: "ready",
      attempt: 1,
      interrupted: false,
      replans: 0,
      feedback: OUT_OF_REACH,
    });
    const next = told(NO_REPLAN_POLICY, again, start);
    expect(effectsOfTurn(next)).toMatchObject([
      { kind: "ExecuteRun", attempt: 1, continues: { interrupted: false, feedback: OUT_OF_REACH } },
    ]);
  });

  it.each([
    [
      "the report",
      StreamCommandSchema,
      (why: string) => ({ ...outOfReach, ask: 1, outcome: { ...OUT_OF_REACH, why } }),
    ],
    [
      "the event",
      StreamEventSchema,
      (why: string) => ({ type: "RunOutOfReach", step: 0, attempt: 1, usage: outOfReach.usage, why }),
    ],
    ["the feedback", FeedbackSchema, (why: string) => ({ ...OUT_OF_REACH, why })],
  ])("says in %s as much as a run that failed may, and no more", (_holder, schema, saying) => {
    expect(schema.safeParse(saying("x".repeat(500))).success).toBe(true);
    expect(schema.safeParse(saying("x".repeat(501))).success).toBe(false);
  });
});
