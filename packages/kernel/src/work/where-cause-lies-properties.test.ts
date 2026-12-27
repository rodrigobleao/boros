import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { choices, plan, policy } from "../testing/arbitraries.ts";
import { type Turn, walk } from "../testing/walk.ts";
import type { StreamCommand } from "./commands.ts";
import type { StreamEvent } from "./events.ts";
import type { PartOfBoros } from "./part-of-boros.ts";

type Parked = Extract<StreamEvent, { readonly type: "StreamParked" }>;

const FOR_SPENT_TRIES: ReadonlySet<Parked["reason"]> = new Set([
  "attempts_exhausted",
  "review_not_converging",
]);

const DROPS_THE_WORD: ReadonlySet<StreamEvent["type"]> = new Set([
  "StreamReplanned",
  "ReviewPassed",
  "StreamResumed",
]);

function parksOf({ events }: Turn): Parked[] {
  return events.flatMap((event) => (event.type === "StreamParked" ? [event] : []));
}

function partsNamedIn(command: StreamCommand): PartOfBoros[] {
  if (!("outcome" in command)) return [];
  const { outcome } = command;
  const holders = "findings" in outcome ? outcome.findings : [outcome];
  return holders.flatMap((holder) =>
    "partOfBoros" in holder && holder.partOfBoros !== undefined ? [holder.partOfBoros] : [],
  );
}

function partsNamedSinceLastDrop(turns: readonly Turn[]): PartOfBoros[] {
  const dropped = turns.findLastIndex(({ events }) => events.some(({ type }) => DROPS_THE_WORD.has(type)));
  return turns
    .slice(Math.max(dropped, 0))
    .flatMap(({ command, events }) => (events.length === 0 ? [] : partsNamedIn(command)));
}

function partsBlamedBy(turn: Turn): PartOfBoros[] {
  return parksOf(turn).flatMap(({ causeLiesIn }) =>
    causeLiesIn?.kind === "boros" ? [causeLiesIn.part] : [],
  );
}

describe("a park, whatever is asked of its stream and in whatever order", () => {
  it("says where its cause lies when the tries are spent, and never for any other reason", async () => {
    await fc.assert(
      fc.property(plan, policy, choices, (steps, limits, picks) => {
        for (const turn of walk(steps, limits, picks, true)) {
          for (const park of parksOf(turn)) {
            expect("causeLiesIn" in park, park.reason).toBe(FOR_SPENT_TRIES.has(park.reason));
            expect("causeLiesIn" in turn.after, park.reason).toBe(FOR_SPENT_TRIES.has(park.reason));
          }
        }
      }),
    );
  });

  it("names only a part that a report named since the stream was last planned, let through or taken up", async () => {
    await fc.assert(
      fc.property(plan, policy, choices, (steps, limits, picks) => {
        const turns = walk(steps, limits, picks, true);
        turns.forEach((turn, place) => {
          const named = partsNamedSinceLastDrop(turns.slice(0, place + 1));
          for (const part of partsBlamedBy(turn)) expect(named).toContainEqual(part);
        });
      }),
    );
  });
});
