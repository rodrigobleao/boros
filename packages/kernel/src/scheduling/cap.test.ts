import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { InstantSchema } from "../shared/instant.ts";
import { capOver, type Spend } from "./cap.ts";

const at = (ms: number) => InstantSchema.parse(ms);
const spends: fc.Arbitrary<Spend[]> = fc.array(
  fc.record({ at: fc.nat({ max: 2_000 }).map(at), microUsd: fc.nat({ max: 50 }) }),
  { maxLength: 12 },
);
const cap = fc.integer({ min: 1, max: 200 });
const window = fc.integer({ min: 1, max: 1_000 });
const now = fc.nat({ max: 2_500 }).map(at);

/** What was spent in the window that ends at an instant, counted the plain way. */
function inWindow(all: readonly Spend[], windowMs: number, instant: number): number {
  return all
    .filter((spend) => spend.at <= instant && spend.at + windowMs > instant)
    .reduce((total, spend) => total + spend.microUsd, 0);
}

describe("a cap on what is spent in a window of time", () => {
  it("is reached exactly when what was spent in the window is the cap or more", async () => {
    await fc.assert(
      fc.property(spends, cap, window, now, (all, capMicroUsd, windowMs, instant) => {
        const found = capOver(all, capMicroUsd, windowMs, instant);
        expect(found.reached).toBe(inWindow(all, windowMs, instant) >= capMicroUsd);
        if (found.reached) expect(found.spentMicroUsd).toBe(inWindow(all, windowMs, instant));
      }),
    );
  });

  it("is left at the instant it names, with nothing more spent, and not a moment before", async () => {
    await fc.assert(
      fc.property(spends, cap, window, now, (all, capMicroUsd, windowMs, instant) => {
        const found = capOver(all, capMicroUsd, windowMs, instant);
        if (!found.reached) return;
        // Only what was already spent counts: nothing that comes later is known.
        const known = all.filter((spend) => spend.at <= instant);
        expect(found.until).toBeGreaterThan(instant);
        expect(inWindow(known, windowMs, found.until)).toBeLessThan(capMicroUsd);
        expect(inWindow(known, windowMs, found.until - 1)).toBeGreaterThanOrEqual(capMicroUsd);
      }),
    );
  });

  it("forgets a spend once the window is over for it, and does not count one that is still to come", () => {
    const all = [
      { at: at(100), microUsd: 60 },
      { at: at(300), microUsd: 60 },
      { at: at(900), microUsd: 500 },
    ];
    expect(capOver(all, 100, 500, at(400))).toEqual({ reached: true, spentMicroUsd: 120, until: at(600) });
    expect(capOver(all, 100, 500, at(599)).reached).toBe(true);
    expect(capOver(all, 100, 500, at(600))).toEqual({ reached: false });
    expect(capOver([], 100, 500, at(400))).toEqual({ reached: false });
  });
});
