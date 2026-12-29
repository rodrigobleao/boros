import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { CauseLiesIn, PartOfBoros } from "../plan/part-of-boros.ts";
import type { StreamCommand } from "../state/commands.ts";
import type { StreamEvent } from "../state/events.ts";
import { choices, plan, policyWithLadderSoonAtItsEnd } from "../testing/arbitraries.ts";
import { type Turn, walk } from "../testing/walk.ts";

type Parked = Extract<StreamEvent, { readonly type: "StreamParked" }>;

const FOR_SPENT_TRIES: ReadonlySet<Parked["reason"]> = new Set([
  "attempts_exhausted",
  "review_not_converging",
]);

const FORGETS_THE_PART_BEFORE: ReadonlySet<StreamEvent["type"]> = new Set([
  "StepDiagnosed",
  "StreamReplanned",
  "ReviewPassed",
  "StreamResumed",
]);

const ENOUGH_WALKS_TO_SPEND_EVERY_TRY = { numRuns: 3_000, seed: 1 };
const EACH_REASON_WITH_EACH_CAUSE = [
  "attempts_exhausted: boros",
  "attempts_exhausted: work",
  "review_not_converging: boros",
  "review_not_converging: work",
];

const IN_THE_WORK: CauseLiesIn = { kind: "work" };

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

function sealsStepForFirstTime({ before, events }: Turn): boolean {
  return "allSealed" in before && !before.allSealed && events.some(({ type }) => type === "StepSealed");
}

function causeSaidBy(turn: Turn): CauseLiesIn | undefined {
  const { command, events } = turn;
  if (events.length === 0) return undefined;
  const [part] = partsNamedIn(command);
  if (part !== undefined) return { kind: "boros", part };
  const forgets = sealsStepForFirstTime(turn) || events.some(({ type }) => FORGETS_THE_PART_BEFORE.has(type));
  return forgets ? IN_THE_WORK : undefined;
}

describe("a park, whatever is asked of its stream and in whatever order", () => {
  it("says where its cause lies when the tries are spent, and never for any other reason", async () => {
    const reasons = new Set<Parked["reason"]>();
    await fc.assert(
      fc.property(plan, policyWithLadderSoonAtItsEnd, choices, (steps, limits, picks) => {
        for (const turn of walk(steps, limits, picks, true)) {
          for (const park of parksOf(turn)) {
            expect("causeLiesIn" in park, park.reason).toBe(FOR_SPENT_TRIES.has(park.reason));
            expect("causeLiesIn" in turn.after, park.reason).toBe(FOR_SPENT_TRIES.has(park.reason));
            reasons.add(park.reason);
          }
        }
      }),
      ENOUGH_WALKS_TO_SPEND_EVERY_TRY,
    );
    expect([...reasons]).toEqual(expect.arrayContaining([...FOR_SPENT_TRIES, "effect_failed"]));
  });

  it("names the last part that a report named and nothing since made the stream forget, and else the work", async () => {
    const seen = new Set<string>();
    await fc.assert(
      fc.property(plan, policyWithLadderSoonAtItsEnd, choices, (steps, limits, picks) => {
        const said: CauseLiesIn[] = [IN_THE_WORK];
        for (const turn of walk(steps, limits, picks, true)) {
          said.push(...[causeSaidBy(turn)].filter((cause) => cause !== undefined));
          for (const { reason, causeLiesIn } of parksOf(turn)) {
            if (causeLiesIn === undefined) continue;
            expect(causeLiesIn).toEqual(said.at(-1));
            seen.add(`${reason}: ${causeLiesIn.kind}`);
          }
        }
      }),
      ENOUGH_WALKS_TO_SPEND_EVERY_TRY,
    );
    expect([...seen].sort()).toEqual(EACH_REASON_WITH_EACH_CAUSE);
  });
});
