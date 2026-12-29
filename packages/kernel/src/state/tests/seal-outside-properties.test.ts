import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { Policy } from "../../policy/policy.ts";
import { plan, policy } from "../../testing/arbitraries.ts";
import { effectsOfTurn } from "../../testing/telling.ts";
import { apply, askOf, OUTSIDE_OF_A_STEP, type Turn, walk } from "../../testing/walk.ts";
import type { StreamCommand } from "../commands.ts";

const choices = fc.array(fc.nat(), { maxLength: 120, size: "max" });

function sealedTurns(turns: readonly Turn[]): Turn[] {
  return turns.filter((turn) => turn.events.some((event) => event.type === "StepSealed"));
}

function sealReportToldOtherwise(command: StreamCommand): StreamCommand {
  if (command.type !== "ReportSeal") return command;
  const { outside, ...without } = command;
  return outside === undefined ? { ...command, outside: OUTSIDE_OF_A_STEP } : without;
}

function whereTurnLeads(turn: Turn) {
  return { status: turn.after.status, ask: askOf(turn.after), effects: effectsOfTurn(turn) };
}

function twinOf(turn: Turn, limits: Policy): Turn {
  return apply(turn.before, sealReportToldOtherwise(turn.command), limits);
}

describe("what a seal says of the paths outside its step", () => {
  it("leads a stream to the same status, the same next effect and the same ask as a seal that says nothing of them", async () => {
    await fc.assert(
      fc.property(plan, policy, choices, fc.boolean(), (steps, limits, picks, withNoise) => {
        for (const turn of sealedTurns(walk(steps, limits, picks, withNoise))) {
          expect(whereTurnLeads(twinOf(turn, limits))).toStrictEqual(whereTurnLeads(turn));
        }
      }),
    );
  });

  it("is said by some of the seals of the walks, and not by others", async () => {
    const walks = await fc.sample(fc.tuple(plan, policy, choices), { numRuns: 200, seed: 11 });
    const seals = walks
      .flatMap(([steps, limits, picks]) => sealedTurns(walk(steps, limits, picks, false)))
      .flatMap((turn) => turn.events.filter((event) => event.type === "StepSealed"));
    expect(seals.some((event) => event.outside !== undefined)).toBe(true);
    expect(seals.some((event) => event.outside === undefined)).toBe(true);
  });
});
