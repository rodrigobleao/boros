import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { PolicySchema } from "../policy/policy.ts";
import { InstantSchema } from "../shared/instant.ts";
import { MS_PER_MINUTE } from "../shared/units.ts";
import { TEST_POLICY } from "../testing/arbitraries.ts";
import { ParkReasonSchema } from "../work/plan.ts";
import { revisitAt } from "./revisit.ts";

const at = InstantSchema.parse(5_000);
const PASSING = ["effect_failed", "planning_failed", "review_failed"] as const;
const reasons = fc.constantFrom(...ParkReasonSchema.options);
const policies = fc
  .record({ times: fc.integer({ min: 0, max: 5 }), afterMinutes: fc.integer({ min: 1, max: 1_440 }) })
  .map((revisit) => PolicySchema.parse({ ...TEST_POLICY, revisit }));

describe("a stream that stopped", () => {
  it.each(PASSING)("is taken up again after the wait of the policy when it stopped for %s", (reason) => {
    const due = revisitAt({ reason, at, revisits: 0 }, TEST_POLICY);
    expect(due).toBe(at + 10 * MS_PER_MINUTE);
  });

  it("is taken up again as many times as the policy says, and then left to its owner", () => {
    const stopped = { reason: "effect_failed", at } as const;
    expect(revisitAt({ ...stopped, revisits: 1 }, TEST_POLICY)).toBe(at + 10 * MS_PER_MINUTE);
    expect(revisitAt({ ...stopped, revisits: 2 }, TEST_POLICY)).toBeUndefined();
    expect(revisitAt({ ...stopped, revisits: 3 }, TEST_POLICY)).toBeUndefined();
  });

  it("is never taken up again by itself for a reason that waiting does not change", async () => {
    await fc.assert(
      fc.property(reasons, policies, fc.nat({ max: 9 }), (reason, policy, revisits) => {
        fc.pre(!PASSING.some((passing) => passing === reason));
        expect(revisitAt({ reason, at, revisits }, policy)).toBeUndefined();
      }),
    );
  });

  it("is taken up again only while the policy has turns left, and never before its wait", async () => {
    await fc.assert(
      fc.property(fc.constantFrom(...PASSING), policies, fc.nat({ max: 9 }), (reason, policy, revisits) => {
        const due = revisitAt({ reason, at, revisits }, policy);
        if (revisits >= policy.revisit.times) expect(due).toBeUndefined();
        else expect(due).toBe(at + policy.revisit.afterMinutes * MS_PER_MINUTE);
      }),
    );
  });
});
