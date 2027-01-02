import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { Policy } from "../../policy/policy.ts";
import type { StreamCommand } from "../../state/commands.ts";
import { copyWhyJoiningWasRefused, isJoiningJudgedByGates } from "../../state/evolution.ts";
import { plan, policy, policyWithLadderSoonAtItsEnd } from "../../testing/arbitraries.ts";
import { effectsOfTurn } from "../../testing/telling.ts";
import { apply, type Turn, walk } from "../../testing/walk.ts";
import { CLASHING_WITH_TRUNK } from "../../testing/walk-examples.ts";
import type { Clashing } from "../clashing-paths.ts";

const choices = fc.array(fc.nat(), { maxLength: 120, size: "max" });
const SAME_WALKS_EVERY_TIME = { numRuns: 1_000, seed: 1 };

type ClashTurn = { readonly turn: Turn; readonly clashing: Clashing | undefined };

function clashesHeardIn(turns: readonly Turn[]): ClashTurn[] {
  return turns.flatMap((turn) => {
    const { before, command, events } = turn;
    if (command.type !== "ReportIntegration" || command.outcome.kind !== "conflict") return [];
    if (isJoiningJudgedByGates(before)) return [];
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

const WHERE_LINES_OF_CLASH_ARE_KEPT = ["clashing", "refusals", "refusalsOfStep", "goOn"];

function withoutClashingPaths(said: unknown): unknown {
  const keptOut = (key: string) => WHERE_LINES_OF_CLASH_ARE_KEPT.includes(key);
  return JSON.parse(JSON.stringify(said, (key, held) => (keptOut(key) ? undefined : held)));
}

function whatTurnLeadsTo(turn: Turn): unknown {
  return withoutClashingPaths({ events: turn.events, after: turn.after, effects: effectsOfTurn(turn) });
}

describe("what a clash says of its paths", () => {
  it("changes nothing else of what the stream decides, holds and asks for, but what its refusals are about and so whether an analyst may let it go on", async () => {
    await fc.assert(
      fc.property(plan, policy, choices, fc.boolean(), (steps, limits, picks, withNoise) => {
        for (const clash of clashesHeardIn(walk(steps, limits, picks, withNoise))) {
          expect(whatTurnLeadsTo(twinOf(clash, limits))).toEqual(whatTurnLeadsTo(clash.turn));
        }
      }),
    );
  });

  it("is in the retry or in the question at the end of the ladder as the trunk reported it, and one of the two follows every clash", async () => {
    const followedBy = new Set<string>();
    await fc.assert(
      fc.property(plan, policyWithLadderSoonAtItsEnd, choices, (steps, limits, picks) => {
        for (const { turn, clashing } of clashesHeardIn(walk(steps, limits, picks, true))) {
          const [event, ...others] = turn.events;
          expect(others).toEqual([]);
          if (event?.type !== "StepRetryGranted" && event?.type !== "AnalystAskedAtLadderEnd") {
            throw new Error(`A clash was followed by ${event?.type}.`);
          }
          const said = clashing === undefined ? {} : { clashing };
          expect(event.feedback).toStrictEqual({
            kind: "conflict",
            ...said,
            ...copyWhyJoiningWasRefused(turn.before),
          });
          followedBy.add(event.type);
        }
      }),
      SAME_WALKS_EVERY_TIME,
    );
    expect(followedBy).toEqual(new Set(["StepRetryGranted", "AnalystAskedAtLadderEnd"]));
  });

  it("is said by some of the clashes of the walks, and not by others, of those that a retry follows", async () => {
    const walks = await fc.sample(fc.tuple(plan, policy, choices), { numRuns: 900, seed: 11 });
    const retried = walks
      .flatMap(([steps, limits, picks]) => clashesHeardIn(walk(steps, limits, picks, false)))
      .filter(({ turn }) => turn.events.some((event) => event.type === "StepRetryGranted"));
    expect(retried.some(({ clashing }) => clashing !== undefined)).toBe(true);
    expect(retried.some(({ clashing }) => clashing === undefined)).toBe(true);
  });
});
