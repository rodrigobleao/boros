import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { Policy } from "../policy/policy.ts";
import { plan, policy } from "../testing/arbitraries.ts";
import { letsIn } from "../testing/telling.ts";
import { type Turn, walk } from "../testing/walk.ts";
import { isAtLeast } from "./risk.ts";
import type { StreamState } from "./state.ts";

const choices = fc.array(fc.nat(), { maxLength: 120, size: "max" });

/** Whether the change still waits for an approval after these events: an assessment asks, a pass answers. */
function stillWaits(waiting: boolean, events: Turn["events"]): boolean {
  return events.reduce((waits, event) => {
    if (event.type === "ChangeAssessed") return event.reviewer !== undefined;
    return event.type === "ReviewPassed" ? false : waits;
  }, waiting);
}

/**
 * Whether the change is above what boros takes into the trunk by itself, and nobody let it in,
 * after these events. An assessment says how high it is, and an authorization lets that commit in.
 */
function stillHeld(held: boolean, events: Turn["events"], limits: Policy): boolean {
  return events.reduce((holds, event) => {
    if (event.type === "ChangeAssessed") return !isAtLeast(limits.risk.autonomy, event.tier);
    return letsIn(event) ? false : holds;
  }, held);
}

/** The events after which a stream has everything the policy allows once more: taken up again, or planned again. */
const ANEW = ["StreamResumed", "StreamReplanned"];

/** How many times the stream was handed to the rescue since it was last taken up or planned again. */
function rescuesSinceTakenUp(events: readonly Turn["events"][number][]): number {
  const since = events.findLastIndex((event) => ANEW.includes(event.type)) + 1;
  return events.slice(since).filter((event) => event.type === "StepRetryGranted" && event.rescue).length;
}

const TOWARDS_THE_TRUNK = ["integrating", "reverifying", "merged"];

/** The commit that a parked stream holds, when it stopped with one. */
function headOf(state: StreamState): string | undefined {
  return state.status === "parked" && "head" in state.at ? state.at.head : undefined;
}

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

  it("never goes towards the trunk when its tier is above what boros takes there by itself, unless someone let that commit in", async () => {
    await fc.assert(
      fc.property(plan, policy, choices, (steps, limits, picks) => {
        let held = false;
        for (const turn of walk(steps, limits, picks, true)) {
          held = stillHeld(held, turn.events, limits);
          if (held) expect(TOWARDS_THE_TRUNK).not.toContain(turn.after.status);
        }
      }),
    );
  });

  it("is let in only as the commit that the stream kept, and by nothing but an authorization", async () => {
    await fc.assert(
      fc.property(plan, policy, choices, (steps, limits, picks) => {
        const changesNothing = ({ command }: Turn) => command.type === "RecordProcessesEnded";
        for (const turn of walk(steps, limits, picks, true).filter((each) => !changesNothing(each))) {
          const waits = turn.before.status === "parked" && turn.before.reason === "needs_authorization";
          if (!waits || turn.events.length === 0) continue;
          // A cancel gives the change up: it stays parked, and lets nothing in.
          if (turn.command.type === "CancelStream") {
            expect(turn.after).toMatchObject({ status: "parked", reason: "cancelled" });
            continue;
          }
          expect(turn.command.type).toBe("AuthorizeStream");
          expect(turn.after).toMatchObject({ status: "integrating", head: headOf(turn.before) });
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

  it("is handed to the rescue at most once each time it is taken up or planned again, and only when the policy names one", async () => {
    await fc.assert(
      fc.property(plan, policy, choices, (steps, limits, picks) => {
        const events: Turn["events"][number][] = [];
        for (const turn of walk(steps, limits, picks, true)) {
          events.push(...turn.events);
          expect(rescuesSinceTakenUp(events)).toBeLessThanOrEqual(limits.routes.rescue ? 1 : 0);
        }
      }),
    );
  });
});
