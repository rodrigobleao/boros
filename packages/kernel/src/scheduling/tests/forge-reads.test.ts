import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { type Policy, PolicySchema } from "../../policy/policy.ts";
import { InstantSchema } from "../../shared/instant.ts";
import { MS_PER_MINUTE, MS_PER_SECOND } from "../../shared/units.ts";
import { instant, policy, TEST_POLICY } from "../../testing/arbitraries.ts";
import { hasForgeBeenSilentTooLong, nextForgeReadAt } from "../effect-tries.ts";

const SILENT_SINCE_MS = 1_000_000_000;

function policyWithForgeReads(forgeReads: object): Policy {
  return PolicySchema.parse({ ...TEST_POLICY, forgeReads });
}

function pauseMs(silentSince: number, now: number, limits: Policy): number {
  return nextForgeReadAt(InstantSchema.parse(silentSince), InstantSchema.parse(now), limits) - now;
}

function pauseSecondsAfter(silentForSeconds: number, limits = TEST_POLICY): number {
  return pauseMs(SILENT_SINCE_MS, SILENT_SINCE_MS + silentForSeconds * MS_PER_SECOND, limits) / MS_PER_SECOND;
}

function pausesOfReadsInRow(reads: number, limits: Policy): number[] {
  const pauses: number[] = [];
  let silentForSeconds = 0;
  for (let read = 0; read < reads; read += 1) {
    const pause = pauseSecondsAfter(silentForSeconds, limits);
    pauses.push(pause);
    silentForSeconds += pause;
  }
  return pauses;
}

function isToldAfter(silentForMs: number, limits = TEST_POLICY): boolean {
  const now = InstantSchema.parse(SILENT_SINCE_MS + silentForMs);
  return hasForgeBeenSilentTooLong(InstantSchema.parse(SILENT_SINCE_MS), now, limits);
}

describe("the next read of a forge that gives no answer", () => {
  it("comes after 15 seconds, then after as long as the silence so far, and never after more than 5 minutes, by default", () => {
    expect(pausesOfReadsInRow(8, TEST_POLICY)).toEqual([15, 15, 30, 60, 120, 240, 300, 300]);
  });

  it.each([
    [0, 15],
    [14, 15],
    [15, 15],
    [16, 16],
    [299, 299],
    [300, 300],
    [301, 300],
    [86_400, 300],
  ])("comes, by default, %d seconds into the silence, %d seconds later", (silentFor, pause) => {
    expect(pauseSecondsAfter(silentFor)).toBe(pause);
  });

  it.each([1, 14])(
    "comes after no more than a longest pause of %d seconds, under the first one",
    (longest) => {
      const limits = policyWithForgeReads({ maxPauseSeconds: longest });
      expect(pausesOfReadsInRow(3, limits)).toEqual([longest, longest, longest]);
    },
  );

  it("is always after now, and never later than the longest pause, wherever the clock stands", async () => {
    await fc.assert(
      fc.property(instant, instant, policy, (silentSince, now, limits) => {
        const pause = pauseMs(silentSince, now, limits);
        expect(pause).toBeGreaterThan(0);
        expect(pause).toBeLessThanOrEqual(limits.forgeReads.maxPauseSeconds * MS_PER_SECOND);
      }),
    );
  });

  it("comes after the first pause when the clock was set back behind the start of the silence", async () => {
    expect(pauseMs(SILENT_SINCE_MS, SILENT_SINCE_MS - 1, TEST_POLICY)).toBe(15_000);
    await fc.assert(
      fc.property(instant, fc.integer({ min: 1 }), policy, (now, setBackMs, limits) => {
        expect(pauseMs(now + setBackMs, now, limits)).toBe(pauseMs(now, now, limits));
      }),
    );
  });

  it("comes after a pause that never shrinks while one silence lasts", async () => {
    await fc.assert(
      fc.property(instant, fc.nat(), fc.nat(), policy, (silentSince, silentForMs, laterMs, limits) => {
        const earlier = silentSince + silentForMs;
        expect(pauseMs(silentSince, earlier + laterMs, limits)).toBeGreaterThanOrEqual(
          pauseMs(silentSince, earlier, limits),
        );
      }),
    );
  });

  it("comes after the longest pause within ten reads of a silence, whatever the policy", async () => {
    await fc.assert(
      fc.property(policy, (limits) => {
        expect(pausesOfReadsInRow(10, limits).at(-1)).toBe(limits.forgeReads.maxPauseSeconds);
      }),
    );
  });
});

describe("a silence of the forge", () => {
  it("is long enough to be told after half an hour, by default, and not a millisecond before", () => {
    const halfHourMs = 1_800_000;
    expect([0, halfHourMs - 1, halfHourMs, halfHourMs + 1].map((ms) => isToldAfter(ms))).toEqual([
      false,
      false,
      true,
      true,
    ]);
  });

  it("is long enough to be told from the minutes of the policy on", async () => {
    await fc.assert(
      fc.property(policy, fc.nat(), (limits, longerMs) => {
        const toldAfterMs = limits.forgeReads.tellAfterMinutes * MS_PER_MINUTE;
        expect(isToldAfter(toldAfterMs - 1, limits)).toBe(false);
        expect(isToldAfter(toldAfterMs + longerMs, limits)).toBe(true);
      }),
    );
  });

  it("is not long enough to be told while the clock stands behind its start", () => {
    expect(isToldAfter(-SILENT_SINCE_MS)).toBe(false);
  });
});
