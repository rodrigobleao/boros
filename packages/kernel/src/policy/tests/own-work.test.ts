import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { assess, isAtLeast } from "../../plan/risk.ts";
import type { StreamEvent } from "../../state/events.ts";
import { plan, policy, TEST_POLICY } from "../../testing/arbitraries.ts";
import { approved, letsIn, reviewing, told } from "../../testing/telling.ts";
import { CHANGES, walk } from "../../testing/walk.ts";
import { policyOfOwnWork } from "../own-work.ts";
import { PolicySchema } from "../policy.ts";

const choices = fc.array(fc.nat(), { maxLength: 120, size: "max" });

const [text, code, manifest, , , , , guide] = CHANGES;

/** An owner who lets everything in unread, and holds a change to what judges it to nothing. */
const lenient = PolicySchema.parse({
  ...TEST_POLICY,
  review: { fromTier: "T3", maxRounds: 4 },
  risk: { autonomy: "T3", judges: { tier: "T0", testsTier: "T0" } },
});

const TOWARDS_THE_TRUNK = ["integrating", "reverifying", "merged"];

type Waits = { readonly unread: boolean; readonly held: boolean };

/**
 * What the change of a stream still waits for after an event: an assessment asks for a reading, and
 * for an authorization when the change touches a check, and a pass and an authorization answer them.
 */
function after(waits: Waits, event: StreamEvent): Waits {
  if (event.type === "ChangeAssessed") return { unread: true, held: (event.judges?.checks.length ?? 0) > 0 };
  if (event.type === "ReviewPassed") return { ...waits, unread: false };
  return letsIn(event) ? { ...waits, held: false } : waits;
}

describe("the policy of work that boros asked of itself", () => {
  it("is the policy of the owner in everything but the review, the autonomy and the tier of its judges", () => {
    expect(policyOfOwnWork(lenient)).toEqual({
      ...lenient,
      review: { fromTier: "T0", maxRounds: 4 },
      risk: { ...lenient.risk, autonomy: "T2", judges: { ...lenient.risk.judges, tier: "T3" } },
    });
  });

  it.each(["T0", "T1", "T2"] as const)(
    "keeps an autonomy of %s, which is not above what such work may enter on",
    (autonomy) => {
      const owner = PolicySchema.parse({ ...TEST_POLICY, risk: { autonomy } });
      expect(policyOfOwnWork(owner).risk.autonomy).toBe(autonomy);
    },
  );

  it("has every change read, also text that nobody runs, and lets an ordinary one in once it was approved", () => {
    const own = policyOfOwnWork(lenient);
    for (const change of [text, code]) {
      expect(reviewing(lenient, change).status).toBe("integrating");
      const read = reviewing(own, change);
      expect(read.status).toBe("reviewing");
      expect(told(own, read, approved).after.status).toBe("integrating");
    }
  });

  it.each([
    ["the commands of the project", manifest],
    ["the guide for agents", guide],
  ])(
    "holds a change to %s for an authorization, read first, whatever the owner allows the rest",
    (_what, change) => {
      const own = policyOfOwnWork(lenient);
      const read = reviewing(own, change);
      expect(read).toMatchObject({ status: "reviewing", tier: "T3" });
      expect(told(own, read, approved).after).toMatchObject({
        status: "parked",
        reason: "needs_authorization",
      });
    },
  );

  it("never asks less of a change than the policy of the owner does", async () => {
    await fc.assert(
      fc.property(policy, fc.constantFrom(...CHANGES), (owner, change) => {
        const own = policyOfOwnWork(owner);
        const usual = assess(change, owner.risk).tier;
        const asked = assess(change, own.risk).tier;
        expect(isAtLeast(asked, usual)).toBe(true);
        expect(isAtLeast(owner.risk.autonomy, own.risk.autonomy)).toBe(true);
        expect(isAtLeast(asked, own.review.fromTier)).toBe(true);
      }),
    );
  });

  it("names a reviewer for every change, whatever its tier", async () => {
    await fc.assert(
      fc.property(plan, policy, choices, (steps, owner, picks) => {
        for (const event of walk(steps, policyOfOwnWork(owner), picks, true).flatMap((turn) => turn.events)) {
          if (event.type === "ChangeAssessed") expect(event.reviewer).toBeDefined();
        }
      }),
    );
  });

  it("never lets a stream towards the trunk unread, and never one that touches its judges unauthorized", async () => {
    await fc.assert(
      fc.property(plan, policy, choices, (steps, owner, picks) => {
        let waits = { unread: false, held: false };
        for (const turn of walk(steps, policyOfOwnWork(owner), picks, true)) {
          waits = turn.events.reduce(after, waits);
          if (TOWARDS_THE_TRUNK.includes(turn.after.status))
            expect(waits).toEqual({ unread: false, held: false });
        }
      }),
    );
  });
});
