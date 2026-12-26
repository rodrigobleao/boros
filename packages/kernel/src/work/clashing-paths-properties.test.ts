import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { Policy } from "../policy/policy.ts";
import { plan, policy } from "../testing/arbitraries.ts";
import { effectsOfTurn } from "../testing/telling.ts";
import { apply, type Turn, walk } from "../testing/walk.ts";
import { CLASHING_WITH_TRUNK } from "../testing/walk-examples.ts";
import type { Clashing } from "./clashing-paths.ts";
import type { StreamCommand } from "./commands.ts";

const choices = fc.array(fc.nat(), { maxLength: 120, size: "max" });

type ClashTurn = { readonly turn: Turn; readonly clashing: Clashing | undefined };

function clashesHeardIn(turns: readonly Turn[]): ClashTurn[] {
  return turns.flatMap((turn) => {
    const { command, events } = turn;
    if (command.type !== "ReportIntegration" || command.outcome.kind !== "conflict") return [];
    return events.length === 0 ? [] : [{ turn, clashing: command.outcome.clashing }];
  });
}

function clashReportToldOtherwise(command: StreamCommand, clashing: Clashing | undefined): StreamCommand {
  if (command.type !== "ReportIntegration") return command;
  const said = clashing === undefined ? { clashing: CLASHING_WITH_TRUNK } : {};
  return { ...command, outcome: { kind: "conflict", ...said } };
}

function twinOf({ turn, clashing }: ClashTurn, limits: Policy): Turn {
  return apply(turn.before, clashReportToldOtherwise(turn.command, clashing), limits);
}

function withoutClashingPaths(said: unknown): unknown {
  return JSON.parse(JSON.stringify(said, (key, held) => (key === "clashing" ? undefined : held)));
}

function whatTurnLeadsTo(turn: Turn): unknown {
  return withoutClashingPaths({ events: turn.events, after: turn.after, effects: effectsOfTurn(turn) });
}

describe("what a clash says of its paths", () => {
  it("changes nothing else of what the stream decides, holds and asks for", async () => {
    await fc.assert(
      fc.property(plan, policy, choices, fc.boolean(), (steps, limits, picks, withNoise) => {
        for (const clash of clashesHeardIn(walk(steps, limits, picks, withNoise))) {
          expect(whatTurnLeadsTo(twinOf(clash, limits))).toEqual(whatTurnLeadsTo(clash.turn));
        }
      }),
    );
  });

  it("is in the retry as the trunk reported it, and in no event that parks the stream", async () => {
    await fc.assert(
      fc.property(plan, policy, choices, (steps, limits, picks) => {
        for (const { turn, clashing } of clashesHeardIn(walk(steps, limits, picks, true))) {
          const [event, ...others] = turn.events;
          expect(others).toEqual([]);
          if (event?.type === "StepRetryGranted") {
            const said = clashing === undefined ? {} : { clashing };
            expect(event.feedback).toStrictEqual({ kind: "conflict", ...said });
          } else {
            expect(event?.type).toBe("StreamParked");
            expect(withoutClashingPaths(event)).toEqual(event);
          }
        }
      }),
    );
  });

  it("is said by some of the clashes of the walks, and not by others, of those that a retry follows", async () => {
    const walks = await fc.sample(fc.tuple(plan, policy, choices), { numRuns: 300, seed: 11 });
    const retried = walks
      .flatMap(([steps, limits, picks]) => clashesHeardIn(walk(steps, limits, picks, false)))
      .filter(({ turn }) => turn.events.some((event) => event.type === "StepRetryGranted"));
    expect(retried.some(({ clashing }) => clashing !== undefined)).toBe(true);
    expect(retried.some(({ clashing }) => clashing === undefined)).toBe(true);
  });
});
