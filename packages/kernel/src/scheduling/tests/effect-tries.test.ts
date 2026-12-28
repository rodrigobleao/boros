import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { PolicySchema } from "../../policy/policy.ts";
import { InstantSchema } from "../../shared/instant.ts";
import { MS_PER_SECOND } from "../../shared/units.ts";
import { instant, TEST_POLICY } from "../../testing/arbitraries.ts";
import { nextEffectTryAt } from "../effect-tries.ts";

/** Past a thousand failures the growth of the pause is endless, which the rule has to survive. */
const failures = fc.nat({ max: 2_000 });
const pauses = fc
  .tuple(fc.integer({ min: 0, max: 3_600 }), fc.integer({ min: 1, max: 3_600 }))
  .filter(([first, longest]) => longest >= first);
const policies = pauses.map(([firstPauseSeconds, maxPauseSeconds]) =>
  PolicySchema.parse({ ...TEST_POLICY, effectTries: { firstPauseSeconds, maxPauseSeconds } }),
);
const pauseSeconds = (failed: number, at: number, policy = TEST_POLICY) =>
  (nextEffectTryAt(failed, InstantSchema.parse(at), policy) - at) / MS_PER_SECOND;

describe("an effect that failed", () => {
  it("waits a minute, then twice as long each time, and never more than a quarter of an hour, by default", () => {
    const waits = [1, 2, 3, 4, 5, 6, 7].map((failed) => pauseSeconds(failed, 5_000));
    expect(waits).toEqual([60, 120, 240, 480, 900, 900, 900]);
  });

  it("waits no less after one more failure", async () => {
    await fc.assert(
      fc.property(failures, instant, policies, (failed, at, policy) => {
        expect(pauseSeconds(failed + 1, at, policy)).toBeGreaterThanOrEqual(pauseSeconds(failed, at, policy));
      }),
    );
  });

  it("waits at least the first pause of the policy and at most its longest", async () => {
    await fc.assert(
      fc.property(failures, instant, policies, (failed, at, policy) => {
        const waited = pauseSeconds(failed, at, policy);
        expect(waited).toBeGreaterThanOrEqual(policy.effectTries.firstPauseSeconds);
        expect(waited).toBeLessThanOrEqual(policy.effectTries.maxPauseSeconds);
      }),
    );
  });

  it("is tried again at once when the first pause of the policy is nothing", async () => {
    await fc.assert(
      fc.property(failures, instant, fc.integer({ min: 1, max: 3_600 }), (failed, at, maxPauseSeconds) => {
        const policy = PolicySchema.parse({
          ...TEST_POLICY,
          effectTries: { firstPauseSeconds: 0, maxPauseSeconds },
        });
        expect(nextEffectTryAt(failed, at, policy)).toBe(at);
      }),
    );
  });
});
