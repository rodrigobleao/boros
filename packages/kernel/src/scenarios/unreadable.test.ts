import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { decide } from "../decide/decide.ts";
import { isOpen } from "../scheduling/open.ts";
import { unreadable } from "../state/evolution.ts";
import { ABSENT, isInFlight, isOver, isUnfinished } from "../state/state.ts";
import { plan, policy } from "../testing/arbitraries.ts";
import { planned } from "../testing/telling.ts";
import { answers, steering, walk } from "../testing/walk.ts";

const choices = fc.array(fc.nat(), { maxLength: 120, size: "max" });

describe("a stream whose log holds an event that cannot be read", () => {
  it("is inconsistent from the state that the events before it gave, and says no event", () => {
    expect(unreadable(planned())).toEqual({ status: "inconsistent", event: undefined, previous: "ready" });
    expect(unreadable(ABSENT)).toEqual({ status: "inconsistent", event: undefined, previous: "absent" });
  });

  it("is over: it holds no place, has no work ahead and is not open", () => {
    const stopped = unreadable(planned());
    expect(isOver(stopped)).toBe(true);
    expect(isInFlight(stopped)).toBe(false);
    expect(isUnfinished(stopped)).toBe(false);
    expect(isOpen(stopped)).toBe(false);
  });

  it("takes no command, wherever it was: not the one it waited for, and nothing that its owner says", async () => {
    await fc.assert(
      fc.property(plan, policy, choices, (steps, limits, picks) => {
        for (const turn of walk(steps, limits, picks, true)) {
          const stopped = unreadable(turn.after);
          const told = [turn.command, ...answers(turn.after, 0, steps), ...steering()];
          for (const command of told) expect(decide(stopped, command, limits).ok).toBe(false);
        }
      }),
    );
  });
});
