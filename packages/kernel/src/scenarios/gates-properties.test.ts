import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { GateFailure } from "../plan/run.ts";
import type { GateOutcome } from "../state/commands.ts";
import type { StreamEvent } from "../state/events.ts";
import { isUnheldRoundBesideChecks } from "../state/evolution.ts";
import { lastNumberGiven } from "../state/progress.ts";
import type { StreamState } from "../state/state.ts";
import { plan, policy } from "../testing/arbitraries.ts";
import { apply, type Turn, walk } from "../testing/walk.ts";

const choices = fc.array(fc.nat(), { maxLength: 120, size: "max" });

/**
 * What the events of a stream say about its gates, read the slow way: how many times in a row they
 * were asked again on the same work, the refusal of a step that does not count yet, and the last
 * refusal of a step that did not repeat.
 */
type Seen = {
  readonly again: number;
  readonly againBeside: number;
  readonly doubted: GateFailure | undefined;
  readonly flaked: GateFailure | undefined;
};

const NOTHING_SEEN: Seen = { again: 0, againBeside: 0, doubted: undefined, flaked: undefined };

const ROUNDS_OF_ONE_PART: readonly string[] = ["checking", "proving"];
const isOnTopOfReview = (purpose: string) => purpose === "integration" || purpose === "entry";

function afterEvent(seen: Seen, event: StreamEvent): Seen {
  switch (event.type) {
    // The gates have new work to judge.
    case "RunSucceeded":
    case "StreamRebased":
      return { ...seen, again: 0 };
    case "EntryGatesAwaited":
      return { ...seen, againBeside: 0 };
    case "StreamResumed":
      return event.outsideTry?.asksAgain === "gates" ? { ...seen, again: 0, againBeside: 0 } : seen;
    case "ChecksAwaited":
      return event.purpose === "change" ? { ...seen, again: 0 } : seen;
    case "GatesAskedAgain": {
      if (event.purpose === "entry") return { ...seen, againBeside: seen.againBeside + 1 };
      const doubted = isOnTopOfReview(event.purpose)
        ? seen.doubted
        : { gate: event.gate, detail: event.detail };
      return { ...seen, again: seen.again + 1, doubted };
    }
    case "GatesFailed":
      return isOnTopOfReview(event.purpose) ? seen : { ...seen, doubted: undefined };
    case "GatesPassed":
      return isOnTopOfReview(event.purpose)
        ? seen
        : { ...seen, doubted: undefined, flaked: seen.doubted ?? seen.flaked };
    default:
      return seen;
  }
}

/** Shows each turn of a walk together with what its events, and the ones before, say about the gates. */
function told(turns: readonly Turn[], onEach: (seen: Seen, turn: Turn) => void): void {
  let seen = NOTHING_SEEN;
  for (const turn of turns) {
    seen = turn.events.reduce(afterEvent, seen);
    onEach(seen, turn);
  }
}

function stateOnceAskedAgain(before: StreamState, { gate, detail }: GateFailure): object {
  if (!("doubts" in before)) throw new Error(before.status);
  const doubts = [...before.doubts, { gate, detail }];
  const awaits = ROUNDS_OF_ONE_PART.includes(before.status) ? {} : { awaits: "gates" };
  return { ...before, ...awaits, doubts, ask: lastNumberGiven(before) + 1, lastAsk: undefined };
}

type AwaitingEitherPart = Extract<StreamState, { status: "verifying" | "reverifying" }>;

function isAwaitingChecksWithNoTry(state: StreamState): state is AwaitingEitherPart {
  if (state.status !== "verifying" && state.status !== "reverifying") return false;
  return state.awaits === "checks" && state.outsideTries.standing.length === 0;
}

function isRefusalOfStandingCause(events: readonly StreamEvent[]): boolean {
  const [refusal, park] = events;
  return (
    refusal?.type === "GatesFailed" && park?.type === "StreamParked" && park.reason === "blocked_outside"
  );
}

describe("gates that refuse the work, whatever else happens to the stream", () => {
  it("are asked again on the same work as many times as the policy says, and only then does the refusal count", async () => {
    await fc.assert(
      fc.property(plan, policy, choices, (steps, limits, picks) => {
        told(walk(steps, limits, picks, true), ({ again, againBeside }, { events }) => {
          const refusal = events.find((event) => event.type === "GatesFailed");
          expect(Math.max(again, againBeside)).toBeLessThanOrEqual(limits.gates.rerunsOnFailure);
          if (refusal !== undefined && !isRefusalOfStandingCause(events)) {
            expect(refusal.purpose === "entry" ? againBeside : again).toBe(limits.gates.rerunsOnFailure);
          }
        });
      }),
    );
  });

  it("change nothing of the stream when they are asked again from the first, but what it waits on and what it doubts", async () => {
    await fc.assert(
      fc.property(plan, policy, choices, (steps, limits, picks) => {
        for (const { before, events, after } of walk(steps, limits, picks, true)) {
          if (events[0]?.type !== "GatesAskedAgain" || isUnheldRoundBesideChecks(before)) continue;
          expect(events).toHaveLength(1);
          expect(after).toEqual(stateOnceAskedAgain(before, events[0]));
        }
      }),
    );
  });

  it("end a round with the same events whether the ones of this machine answered or the checks at the remote after them", async () => {
    const refused = { kind: "failed", gate: "tests", detail: "1 failed" } as const;
    const couldNotRun = { kind: "could_not_run", gate: "tests", detail: "It said nothing." } as const;
    const outcomes: GateOutcome[] = [{ kind: "passed" }, refused, { ...refused, certain: true }, couldNotRun];
    let waited = 0;
    await fc.assert(
      fc.property(plan, policy, choices, (steps, limits, picks) => {
        for (const { after } of walk(steps, limits, picks, true)) {
          if (!isAwaitingChecksWithNoTry(after) || isUnheldRoundBesideChecks(after)) continue;
          waited += 1;
          for (const outcome of outcomes) {
            const report = { type: "ReportGates", ask: after.ask, outcome } as const;
            const { events } = apply({ ...after, awaits: "gates" }, report, limits);
            expect(events).not.toEqual([]);
            expect(apply(after, report, limits).events).toEqual(events);
          }
        }
      }),
    );
    expect(waited).toBeGreaterThan(0);
  });

  it("tell the reviewer of the last refusal that did not repeat, and of none that did", async () => {
    await fc.assert(
      fc.property(plan, policy, choices, (steps, limits, picks) => {
        told(walk(steps, limits, picks, true), ({ flaked }, { after }) => {
          if (after.status === "reviewing") expect(after.flaked).toEqual(flaked);
        });
      }),
    );
  });

  it("are never asked again when the policy says that a refusal counts at once", async () => {
    await fc.assert(
      fc.property(plan, policy, choices, (steps, limits, picks) => {
        const strict = { ...limits, gates: { ...limits.gates, rerunsOnFailure: 0 } };
        for (const { events } of walk(steps, strict, picks, true)) {
          expect(events.map((event) => event.type)).not.toContain("GatesAskedAgain");
        }
      }),
    );
  });
});
