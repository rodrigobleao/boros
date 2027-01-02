import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { Policy } from "../../policy/policy.ts";
import { MS_PER_MINUTE } from "../../shared/units.ts";
import { choices, plan, policy } from "../../testing/arbitraries.ts";
import { walkThroughOutsideCauses } from "../../testing/outside-tries.ts";
import {
  listMomentsAfterParks,
  type MomentOfProject,
  nameCauseForTest,
  turnsByStream,
} from "../../testing/stops-outside.ts";
import type { StoppedOutside } from "../outside-tries-in-turn.ts";

type Parked = Extract<StoppedOutside, { readonly status: "parked" }>;

const NAMES = ["books", "maps", "notes"] as const;
const WALKS = { numRuns: 100 };
const WALKS_FROM_ONE_SEED = { ...WALKS, seed: 1 };

const lives = fc.record({
  steps: plan,
  limits: policy,
  picks: fc.tuple(choices, choices, choices),
  times: fc.integer({ min: 0, max: 10 }),
  waits: fc.tuple(fc.integer({ min: 1, max: 1_440 }), fc.integer({ min: 1, max: 1_440 })),
  rehearsals: fc.array(fc.integer({ min: 1, max: 120 }), { maxLength: 3 }),
});

type JudgeMoment = (moment: MomentOfProject, outsideTries: Policy["outsideTries"]) => void;
type Lives = typeof lives extends fc.Arbitrary<infer Drawn> ? Drawn : never;

function judgeEveryMoment(
  { steps, limits, picks, times, waits, rehearsals }: Lives,
  judgeMoment: JudgeMoment,
): void {
  const outsideTries = { times, firstWaitMinutes: Math.min(...waits), maxWaitMinutes: Math.max(...waits) };
  const walks = NAMES.map((name, place) => [
    name,
    walkThroughOutsideCauses(steps, { ...limits, outsideTries }, picks[place] ?? []),
  ]);
  const moments = listMomentsAfterParks(Object.fromEntries(walks), rehearsals);
  for (const moment of moments) judgeMoment(moment, outsideTries);
}

async function forEveryMomentAfterPark(judgeMoment: JudgeMoment): Promise<void> {
  await fc.assert(
    fc.property(lives, (drawn) => judgeEveryMoment(drawn, judgeMoment)),
    WALKS,
  );
}

const parkedIn = ({ stopped }: MomentOfProject): Parked[] =>
  stopped.filter((stream) => stream.status === "parked");

describe("the turns of the streams of a project that outside causes stopped, whatever its logs say", () => {
  it("have at most one stream of each cause due by the clock", async () => {
    await forEveryMomentAfterPark((moment, outsideTries) => {
      const turns = turnsByStream(moment.stopped, moment.passes, outsideTries);
      const dueByClock = parkedIn(moment).filter(({ id }) => {
        const turn = turns[id];
        return turn?.kind === "due" && turn.because.kind === "wait_over";
      });
      const causes = dueByClock.map(({ cause }) => nameCauseForTest(cause));
      expect(new Set(causes).size).toBe(causes.length);
    });
  });

  it("answer for each parked stream and no other, and have none due with no try left", async () => {
    await forEveryMomentAfterPark((moment, outsideTries) => {
      const turns = turnsByStream(moment.stopped, moment.passes, outsideTries);
      const parked = parkedIn(moment);
      expect(Object.keys(turns).toSorted()).toEqual(parked.map(({ id }) => id).toSorted());
      for (const { id, triesMade } of parked) {
        const turn = turns[id];
        expect(turn?.kind === "tries_over").toBe(triesMade >= outsideTries.times);
      }
    });
  });

  it("have no wait shorter than the one before nor longer than the longest", async () => {
    await forEveryMomentAfterPark((moment, outsideTries) => {
      for (const parked of parkedIn(moment)) {
        const waits = Array.from({ length: outsideTries.times }, (_, triesMade) => {
          const turn = turnsByStream([{ ...parked, triesMade }], [], outsideTries)[parked.id];
          return turn?.kind === "due" ? (turn.at - parked.lastParkedAt) / MS_PER_MINUTE : Number.NaN;
        });
        expect(waits).toEqual(waits.toSorted((one, other) => one - other));
        expect(waits[0] ?? outsideTries.firstWaitMinutes).toBe(outsideTries.firstWaitMinutes);
        expect(Math.max(0, ...waits)).toBeLessThanOrEqual(outsideTries.maxWaitMinutes);
      }
    });
  });

  it("are the same in whatever order the streams are given", async () => {
    await forEveryMomentAfterPark(({ stopped, passes }, outsideTries) => {
      const turns = turnsByStream(stopped, passes, outsideTries);
      const [first, ...others] = stopped;
      const moved = first === undefined ? [] : [...others, first];
      expect(turnsByStream(stopped.toReversed(), passes, outsideTries)).toEqual(turns);
      expect(turnsByStream(moved, passes, outsideTries)).toEqual(turns);
    });
  });

  it("are reached by these logs with each answer there is, and with tries left whose waits can grow", async () => {
    const met = new Set<string>();
    for (const drawn of await fc.sample(lives, WALKS_FROM_ONE_SEED)) {
      judgeEveryMoment(drawn, ({ stopped, passes }, outsideTries) => {
        for (const turn of Object.values(turnsByStream(stopped, passes, outsideTries))) {
          met.add(turn.kind === "due" ? turn.because.kind : turn.kind);
        }
        const { times, firstWaitMinutes, maxWaitMinutes } = outsideTries;
        if (times > 1 && maxWaitMinutes > firstWaitMinutes) met.add("waits that grow");
      });
    }
    const due = ["wait_over", "gone_on_trunk", "gone_on_stream"];
    expect(met).toEqual(new Set([...due, "waits_for_first", "tries_over", "waits that grow"]));
  });
});
