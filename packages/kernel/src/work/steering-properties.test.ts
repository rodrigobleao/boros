import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { streamBudgetMicroUsd } from "../policy/policy.ts";
import { plan, policy } from "../testing/arbitraries.ts";
import { answers, apply, askOf, type Turn, walk } from "../testing/walk.ts";
import type { StreamCommand } from "./commands.ts";
import { spentBy, startsASession } from "./resume.ts";
import { isUnfinished, type Unfinished } from "./state.ts";

const choices = fc.array(fc.nat(), { maxLength: 120, size: "max" });

describe("a stream that is told to stop, whatever it is doing", () => {
  it("stops exactly when it has work ahead of it and is not entering the trunk, and keeps where it was", async () => {
    await fc.assert(
      fc.property(plan, policy, choices, (steps, limits, picks) => {
        for (const turn of walk(steps, limits, picks, true)) {
          if (turn.command.type !== "CancelStream") continue;
          const stops = isUnfinished(turn.before) && turn.before.status !== "integrating";
          expect(turn.events.length > 0).toBe(stops);
          if (stops)
            expect(turn.after).toMatchObject({ status: "parked", reason: "cancelled", at: turn.before });
        }
      }),
    );
  });

  it("never takes, at any later moment, an answer to what it was waiting for when it stopped", async () => {
    await fc.assert(
      fc.property(plan, policy, choices, (steps, limits, picks) => {
        const givenUp: StreamCommand[] = [];
        walk(steps, limits, picks, true).forEach((turn, index) => {
          for (const late of givenUp) expect(apply(turn.before, late, limits).events).toEqual([]);
          const stopped = turn.command.type === "CancelStream" && turn.events.length > 0;
          if (stopped) givenUp.push(...answers(turn.before, index).filter((answer) => "ask" in answer));
        });
      }),
    );
  });
});

/**
 * The turns in which a parked stream was taken up again: where it had stopped, and where it goes on
 * from. A stream that is taken up always has work ahead of it.
 */
function takenUp(turns: readonly Turn[]): { at: Unfinished; after: Unfinished }[] {
  return turns.flatMap(({ before, command, events, after }) => {
    if (command.type !== "ResumeStream" || events.length === 0 || before.status !== "parked") return [];
    if (!isUnfinished(after)) throw new Error(`A stream was taken up into ${after.status}.`);
    return [{ at: before.at, after }];
  });
}

const planOf = (state: Unfinished) => ("plan" in state ? state.plan : undefined);
const stepOf = (state: Unfinished) => ("step" in state ? state.step : undefined);

describe("a stream that is taken up again, whatever stopped it", () => {
  it("has work ahead of it, and lost nothing: what it spent, its plan and its step are as they were", async () => {
    await fc.assert(
      fc.property(plan, policy, choices, (steps, limits, picks) => {
        for (const { at, after } of takenUp(walk(steps, limits, picks, true))) {
          expect(spentBy(after)).toBe(spentBy(at));
          expect(askOf(after)).toBeGreaterThanOrEqual(askOf(at));
          expect(planOf(after)).toEqual(planOf(at));
          expect(stepOf(after)).toBe(stepOf(at));
        }
      }),
    );
  });

  it("goes back to wait for a start, or waits again for exactly what it waited for", async () => {
    await fc.assert(
      fc.property(plan, policy, choices, (steps, limits, picks) => {
        for (const { at, after } of takenUp(walk(steps, limits, picks, true))) {
          const startsOver = at.status === "planning" ? "queued" : "ready";
          expect([at.status, startsOver]).toContain(after.status);
        }
      }),
    );
  });

  it("starts no session while its budget is spent", async () => {
    await fc.assert(
      fc.property(plan, policy, choices, (steps, limits, picks) => {
        for (const { after } of takenUp(walk(steps, limits, picks, true))) {
          if (startsASession(after)) expect(spentBy(after)).toBeLessThan(streamBudgetMicroUsd(limits));
        }
      }),
    );
  });

  it("is never one that waits for an authorization", async () => {
    await fc.assert(
      fc.property(plan, policy, choices, (steps, limits, picks) => {
        for (const { before, command, events } of walk(steps, limits, picks, true)) {
          const waits = before.status === "parked" && before.reason === "needs_authorization";
          if (waits && command.type === "ResumeStream") expect(events).toEqual([]);
        }
      }),
    );
  });
});
