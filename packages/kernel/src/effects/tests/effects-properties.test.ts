import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { isInFlight, isOver, type StreamState, type StreamStatus } from "../../state/state.ts";
import { plan, policy, policyWithLadderSoonAtItsEnd } from "../../testing/arbitraries.ts";
import { askOf, type Turn, walk } from "../../testing/walk.ts";
import type { AskedEffect, Effect } from "../effects.ts";
import { effectsAfter } from "../effects.ts";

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

/**
 * The one effect that a stream waits for. A stream that was told to stop waits for the one of the
 * work that goes on, and one whose gates passed on this machine for the checks at the remote.
 */
function awaitedBy(state: StreamState): Effect["kind"] | undefined {
  if ("awaits" in state && state.awaits === "checks") return "AwaitChecks";
  const waiting = state.status === "stopping" ? state.at : state;
  return waiting.status === "analyzing" ? ASKED_OF_ANALYST[waiting.question] : AWAITED[waiting.status];
}

/**
 * The effects still waiting for an answer after a turn: a report answers the oldest one. A stream
 * that is parked by a cancel gives up the one it waited for, and one that is told to stop while an
 * agent works for it keeps waiting for that work.
 */
function stillPending(pending: readonly AskedEffect[], turn: Turn): AskedEffect[] {
  if (turn.events.length === 0) return [...pending];
  if (turn.command.type === "CancelStream") return turn.after.status === "parked" ? [] : [...pending];
  const waiting = turn.command.type.startsWith("Report") ? pending.slice(1) : [...pending];
  return [...waiting, ...askedAfter(turn)];
}

describe("the effects of a stream", () => {
  it("are exactly one while it is in flight, of the kind it waits for, and none otherwise", async () => {
    const seen = new Set<string>();
    await fc.assert(
      fc.property(plan, policyWithLadderSoonAtItsEnd, choices, (steps, limits, picks) => {
        let pending: AskedEffect[] = [];
        for (const turn of walk(steps, limits, picks, true)) {
          pending = stillPending(pending, turn);
          const awaited = awaitedBy(turn.after);
          expect(pending.map((effect) => effect.kind)).toEqual(awaited ? [awaited] : []);
          expect(isInFlight(turn.after)).toBe(awaited !== undefined);
          if (awaited !== undefined) seen.add(awaited);
        }
      }),
      SAME_WALKS_EVERY_TIME,
    );
    expect(seen).toContain("AnalyzeLadderEnd");
  });

  it("each carry a number that no earlier one had, and it is the one the stream waits on", async () => {
    const seen = new Set<string>();
    await fc.assert(
      fc.property(plan, policyWithLadderSoonAtItsEnd, choices, (steps, limits, picks) => {
        let last = 0;
        for (const turn of walk(steps, limits, picks, true)) {
          for (const effect of askedAfter(turn)) {
            expect(effect.ask).toBeGreaterThan(last);
            expect(effect.ask).toBe(askOf(turn.after));
            last = effect.ask;
            seen.add(effect.kind);
          }
        }
      }),
      SAME_WALKS_EVERY_TIME,
    );
    expect(seen).toContain("AnalyzeLadderEnd");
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
