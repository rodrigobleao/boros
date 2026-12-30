import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { choices, plan, policy } from "../../testing/arbitraries.ts";
import { isToldBesideWork, leaveOutUrgency } from "../../testing/asked-by-nothing.ts";
import { effectsOfTurn } from "../../testing/telling.ts";
import { type Turn, walk } from "../../testing/walk.ts";
import { findPlanToDivide } from "../decide-planning.ts";

const walkOfAnyPlan = fc.tuple(plan, policy, choices);

const SAME_WALKS_EVERY_TIME = { numRuns: 1_500, seed: 1 };

const partsNamedIn = ({ events }: Turn) =>
  events.flatMap((event) => (event.type === "StreamDivided" ? [event.parts] : []));

const isPlannedIn = ({ events }: Turn) => events.some(({ type }) => type === "StreamPlanned");

describe("a stream, whatever is asked of it and in whatever order", () => {
  it("is divided exactly when its plan is over the limit, into as many distinct names as steps", async () => {
    await fc.assert(
      fc.property(walkOfAnyPlan, ([steps, limits, picks]) => {
        const isOverLimit = limits.maxStepsPerStream !== undefined && steps.length > limits.maxStepsPerStream;
        for (const turn of walk(steps, limits, picks, true)) {
          const parts = partsNamedIn(turn);
          expect(parts).toHaveLength(isPlannedIn(turn) && isOverLimit ? 1 : 0);
          for (const names of parts) {
            expect(turn.after).toStrictEqual({ status: "divided", parts: names });
            expect(new Set(names).size).toBe(steps.length);
            expect(names).toHaveLength(steps.length);
          }
        }
      }),
    );
  });

  it("has its plan told as the one to divide before every division, and before no other thing that happens", async () => {
    await fc.assert(
      fc.property(walkOfAnyPlan, ([steps, limits, picks]) => {
        for (const turn of walk(steps, limits, picks, true)) {
          if (turn.events.length === 0) continue;
          const toDivide = findPlanToDivide(turn.before, turn.command, limits);
          expect(toDivide).toEqual(partsNamedIn(turn).length > 0 ? steps : undefined);
        }
      }),
    );
  });

  it("asks for nothing once it is divided, and never moves again: it is told only of processes that were ended and of its urgency", async () => {
    await fc.assert(
      fc.property(walkOfAnyPlan, ([steps, limits, picks]) => {
        for (const turn of walk(steps, limits, picks, true)) {
          if (turn.after.status === "divided") expect(effectsOfTurn(turn)).toEqual([]);
          if (turn.before.status !== "divided") continue;
          expect(turn.events.length === 0 || isToldBesideWork(turn.command)).toBe(true);
          expect(leaveOutUrgency(turn.after)).toStrictEqual(leaveOutUrgency(turn.before));
        }
      }),
    );
  });

  it("is walked to a division from a plan brought and from one planned, and told to go on after both", async () => {
    const turns = (await fc.sample(walkOfAnyPlan, SAME_WALKS_EVERY_TIME)).flatMap(([steps, limits, picks]) =>
      walk(steps, limits, picks, true),
    );
    const dividedBy = turns
      .filter((turn) => partsNamedIn(turn).length > 0)
      .map(({ command }) => command.type);
    expect([...new Set(dividedBy)].sort()).toEqual(["PlanStream", "ReportPlan"]);
    const toldAfter = turns
      .filter(({ before }) => before.status === "divided")
      .map(({ command }) => command.type);
    expect([...new Set(toldAfter)]).toEqual(
      expect.arrayContaining(["CancelStream", "ResumeStream", "AuthorizeStream", "StartWork", "PlanStream"]),
    );
  });
});
