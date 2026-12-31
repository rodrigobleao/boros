import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { Plan } from "../../plan/plan.ts";
import type { Policy } from "../../policy/policy.ts";
import { isUnheldRoundBesideChecks } from "../../state/evolution.ts";
import {
  isInFlight,
  isOver,
  isWaitingAfterGivingPlace,
  type StreamState,
  type StreamStatus,
} from "../../state/state.ts";
import { plan, policy, policyWithLadderSoonAtItsEnd } from "../../testing/arbitraries.ts";
import { isToldBesideWork } from "../../testing/asked-by-nothing.ts";
import { awaitingBothRounds } from "../../testing/both-rounds.ts";
import { askOf, type Turn, walk, walkFrom } from "../../testing/walk.ts";
import { type AskedEffect, type Effect, effectsAfter } from "../effects.ts";

const choices = fc.array(fc.nat(), { maxLength: 120, size: "max" });
const SAME_WALKS_EVERY_TIME = { numRuns: 1_000, seed: 1 };

const ASKED_OF_ANALYST = { past_forecast: "AnalyzeSpending", ladder_end: "AnalyzeLadderEnd" } as const;

/** The one effect a stream in flight is waiting for. */
const AWAITED: Partial<Record<StreamStatus, Effect["kind"]>> = {
  planning: "PlanWork",
  running: "ExecuteRun",
  verifying: "RunGates",
  diagnosing: "DiagnoseStep",
  replanning: "ReplanWork",
  sealing: "SealStep",
  checking: "AwaitChecks",
  assessing: "AssessChange",
  reviewing: "ReviewChange",
  integrating: "Integrate",
  reverifying: "RunGates",
  proving: "RunGates",
};

/** The effects of a decision that the stream waits to hear of. An announcement is not one of them. */
function askedAfter(turn: Turn): AskedEffect[] {
  return effectsAfter(turn.before, turn.events).effects.flatMap((effect) =>
    "ask" in effect ? [effect] : [],
  );
}

function awaitedBy(state: StreamState): Effect["kind"][] {
  if (isWaitingAfterGivingPlace(state)) return [];
  if (isUnheldRoundBesideChecks(state)) {
    return state.unheld.hasPassed ? ["AwaitChecks"] : ["AwaitChecks", "RunGates"];
  }
  if ("awaits" in state && state.awaits === "checks") return ["AwaitChecks"];
  const waiting = state.status === "stopping" ? state.at : state;
  const kind = waiting.status === "analyzing" ? ASKED_OF_ANALYST[waiting.question] : AWAITED[waiting.status];
  return kind === undefined ? [] : [kind];
}

const LEAVES_THE_OTHER_ROUND_UNDER_WAY = ["GatesPassed", "GatesAskedAgain"];

function stillPending(pending: readonly AskedEffect[], turn: Turn): AskedEffect[] {
  const { command, events, after } = turn;
  const [first] = events;
  if (first === undefined) return [...pending];
  if (command.type === "CancelStream") return after.status === "parked" ? [] : [...pending];
  if (!("ask" in command) || isToldBesideWork(command)) return [...pending, ...askedAfter(turn)];
  const isOtherLeft = LEAVES_THE_OTHER_ROUND_UNDER_WAY.includes(first.type);
  const waiting = isOtherLeft ? pending.filter(({ ask }) => ask !== command.ask) : [];
  return [...waiting, ...askedAfter(turn)];
}

function numberWaitedOnFor({ kind }: AskedEffect, state: StreamState): number {
  return kind === "RunGates" && isUnheldRoundBesideChecks(state) ? state.unheld.ask : askOf(state);
}

const BOTH_ROUNDS = awaitingBothRounds();

type WalkedStream = {
  readonly from: string;
  readonly drawn: { readonly numRuns: number; readonly seed: number };
  readonly asked: readonly AskedEffect[];
  readonly turnsOf: (steps: Plan, limits: Policy, picks: readonly number[]) => Turn[];
  readonly reaches: Effect["kind"];
};

const WALKED_STREAMS: readonly WalkedStream[] = [
  {
    from: "its request on",
    drawn: SAME_WALKS_EVERY_TIME,
    asked: [],
    turnsOf: (steps, limits, picks) => walk(steps, limits, picks, true),
    reaches: "AnalyzeLadderEnd",
  },
  {
    from: "its two rounds before the trunk on",
    drawn: { numRuns: 300, seed: 1 },
    asked: [
      { kind: "AwaitChecks", purpose: "integration", ask: BOTH_ROUNDS.ask },
      { kind: "RunGates", purpose: "entry", ask: BOTH_ROUNDS.unheld.ask },
    ],
    turnsOf: (steps, limits, picks) => walkFrom(BOTH_ROUNDS, steps, limits, picks.slice(0, 40), true),
    reaches: "Integrate",
  },
];

describe.each(WALKED_STREAMS)("the effects of a stream, from $from", ({ drawn, asked, turnsOf, reaches }) => {
  it("are exactly one while it is in flight, or one for each of the two rounds before the trunk, and none otherwise", async () => {
    const seen = new Set<string>();
    await fc.assert(
      fc.property(plan, policyWithLadderSoonAtItsEnd, choices, (steps, limits, picks) => {
        let pending = [...asked];
        for (const turn of turnsOf(steps, limits, picks)) {
          pending = stillPending(pending, turn);
          const awaited = awaitedBy(turn.after);
          expect(pending.map(({ kind }) => kind).sort()).toEqual(awaited);
          expect(isInFlight(turn.after)).toBe(awaited.length > 0);
          for (const kind of awaited) seen.add(kind);
        }
      }),
      drawn,
    );
    expect(seen).toContain(reaches);
  });

  it("each carry a number that no earlier one had, and it is one the stream waits on", async () => {
    const seen = new Set<string>();
    await fc.assert(
      fc.property(plan, policyWithLadderSoonAtItsEnd, choices, (steps, limits, picks) => {
        let last = asked.at(-1)?.ask ?? 0;
        for (const turn of turnsOf(steps, limits, picks)) {
          for (const effect of askedAfter(turn)) {
            expect(effect.ask).toBeGreaterThan(last);
            expect(effect.ask).toBe(numberWaitedOnFor(effect, turn.after));
            last = effect.ask;
            seen.add(effect.kind);
          }
        }
      }),
      drawn,
    );
    expect(seen).toContain(reaches);
  });
});

/** How the decision of a turn says the stream ended, when it says so. */
function announcedIn(turn: Turn): string[] {
  const { effects } = effectsAfter(turn.before, turn.events);
  return effects.flatMap((effect) => (effect.kind === "Announce" ? [effect.ending] : []));
}

describe("what a decision calls for", () => {
  it("is said with the state that the decision leaves", async () => {
    await fc.assert(
      fc.property(plan, policy, choices, (steps, limits, picks) => {
        for (const turn of walk(steps, limits, picks, true)) {
          expect(effectsAfter(turn.before, turn.events).state).toEqual(turn.after);
        }
      }),
    );
  });
});

describe("the end of a stream", () => {
  it("is announced once, in the decision that ends it, as merged or as parked, and never as divided", async () => {
    await fc.assert(
      fc.property(plan, policy, choices, (steps, limits, picks) => {
        for (const turn of walk(steps, limits, picks, true)) {
          const endsHere = !isOver(turn.before) && isOver(turn.after);
          const isAnnounced = endsHere && turn.after.status !== "divided";
          expect(announcedIn(turn)).toEqual(isAnnounced ? [turn.after.status] : []);
        }
      }),
    );
  });
});
