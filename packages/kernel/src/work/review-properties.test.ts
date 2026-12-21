import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { Policy } from "../policy/policy.ts";
import { plan, policy } from "../testing/arbitraries.ts";
import { type Turn, walk } from "../testing/walk.ts";
import { isAtLeast } from "./risk.ts";

const choices = fc.array(fc.nat(), { maxLength: 120, size: "max" });

/** Whether the change still waits for an approval after these events: an assessment asks, a pass answers. */
function stillWaits(waiting: boolean, events: Turn["events"]): boolean {
  return events.reduce((waits, event) => {
    if (event.type === "ChangeAssessed") return event.reviewer !== undefined;
    return event.type === "ReviewPassed" ? false : waits;
  }, waiting);
}

/** Whether the change is above what boros takes into the trunk by itself, after these events. */
function stillHeld(held: boolean, events: Turn["events"], limits: Policy): boolean {
  const assessed = events.findLast((event) => event.type === "ChangeAssessed");
  return assessed ? !isAtLeast(limits.risk.autonomy, assessed.tier) : held;
}

const TOWARDS_THE_TRUNK = ["integrating", "reverifying", "merged"];

describe("the change of a stream, whatever is asked of it and in whatever order", () => {
  it("never reaches the trunk without an approval when its tier asks for a review", async () => {
    await fc.assert(
      fc.property(plan, policy, choices, (steps, limits, picks) => {
        let waits = false;
        for (const turn of walk(steps, limits, picks, true)) {
          waits = stillWaits(waits, turn.events);
          if (TOWARDS_THE_TRUNK.includes(turn.after.status)) expect(waits).toBe(false);
        }
      }),
    );
  });

  it("never reaches the trunk when its tier is above what boros takes there by itself", async () => {
    await fc.assert(
      fc.property(plan, policy, choices, (steps, limits, picks) => {
        let held = false;
        for (const turn of walk(steps, limits, picks, true)) {
          held = stillHeld(held, turn.events, limits);
          if (held) expect(turn.after.status).toBe("parked");
        }
      }),
    );
  });

  it("is reviewed at most as many times as the policy says, plus once after a rescue", async () => {
    await fc.assert(
      fc.property(plan, policy, choices, (steps, limits, picks) => {
        const most = limits.review.maxRounds + (limits.routes.rescue ? 1 : 0);
        for (const { after } of walk(steps, limits, picks, true)) {
          if ("reviewRound" in after) expect(after.reviewRound).toBeLessThanOrEqual(most);
        }
      }),
    );
  });

  it("is asked of a reviewer that gives no verdict at most as many times as a step is attempted", async () => {
    await fc.assert(
      fc.property(plan, policy, choices, (steps, limits, picks) => {
        for (const { after } of walk(steps, limits, picks, true)) {
          if (after.status === "reviewing") expect(after.failures).toBeLessThan(limits.maxAttemptsPerStep);
        }
      }),
    );
  });

  it("is handed to the rescue at most once, and only when the policy names one", async () => {
    await fc.assert(
      fc.property(plan, policy, choices, (steps, limits, picks) => {
        const handed = walk(steps, limits, picks, true)
          .flatMap((turn) => turn.events)
          .filter((event) => event.type === "StepRetryGranted" && event.rescue);
        expect(handed.length).toBeLessThanOrEqual(limits.routes.rescue ? 1 : 0);
      }),
    );
  });
});
