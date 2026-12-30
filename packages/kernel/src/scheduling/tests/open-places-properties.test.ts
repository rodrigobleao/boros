import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { type Instant, InstantSchema } from "../../shared/instant.ts";
import {
  type BoundsOfPlaces,
  type ConditionsOfPlaces,
  type KeptPlaces,
  KeptPlacesSchema,
  keepPlacesAfterReading,
  LONGEST_GAP_BETWEEN_READINGS_MS,
  type MachineReading,
} from "../open-places.ts";

const MINUTE_MS = 60_000;
const START_MS = 10_000 * MINUTE_MS;
const MAX_LOAD = 1.5;
const MIN_FREE_BYTES = 4_000;

type Turn = {
  readonly gapMs: number;
  readonly reading: MachineReading;
  readonly doesStreamWait: boolean;
  readonly hasCheckOutOfTime: boolean;
  readonly bounds: BoundsOfPlaces;
};
type Taken = Turn & {
  readonly now: Instant;
  readonly before: KeptPlaces | undefined;
  readonly after: KeptPlaces;
};

const boundsOfPlaces: fc.Arbitrary<BoundsOfPlaces> = fc
  .tuple(fc.integer({ min: 1, max: 5 }), fc.integer({ min: 0, max: 5 }))
  .map(([lowest, more]) => ({ lowest, highest: lowest + more }));

const loadWithin = fc.constantFrom(0, 1, MAX_LOAD);
const loadOver = fc.constantFrom(1.51, 3, 40);
const memoryFree = fc.constantFrom(MIN_FREE_BYTES, 9_000);
const memoryShort = fc.constantFrom(0, MIN_FREE_BYTES - 1);

const readingOf = (load: fc.Arbitrary<number>, memory: fc.Arbitrary<number>): fc.Arbitrary<MachineReading> =>
  fc.record({ kind: fc.constant("read" as const), loadPerProcessor: load, freeBytes: memory });

const fitting = readingOf(loadWithin, memoryFree);
const loaded = readingOf(loadOver, memoryFree);
const shortOfMemory = readingOf(fc.oneof(loadWithin, loadOver), memoryShort);
const unread: fc.Arbitrary<MachineReading> = fc.constant({ kind: "unread", why: "no answer" });

const gap = fc.oneof(
  { weight: 12, arbitrary: fc.constant(MINUTE_MS) },
  { weight: 1, arbitrary: fc.integer({ min: -MINUTE_MS, max: LONGEST_GAP_BETWEEN_READINGS_MS + MINUTE_MS }) },
);

const turnsOf = (reading: fc.Arbitrary<MachineReading>, bounds: BoundsOfPlaces): fc.Arbitrary<Turn> =>
  fc.record({
    gapMs: gap,
    reading,
    doesStreamWait: fc.oneof({ weight: 4, arbitrary: fc.constant(true) }, fc.constant(false)),
    hasCheckOutOfTime: fc.boolean(),
    bounds: fc.constant(bounds),
  });

const stretchOfTurns = boundsOfPlaces.chain((bounds) =>
  fc.oneof(
    ...[fitting, loaded, shortOfMemory, unread].map((reading) =>
      fc.array(turnsOf(reading, bounds), { minLength: 1, maxLength: 15 }),
    ),
  ),
);
const manyTurns = fc
  .tuple(fc.array(stretchOfTurns, { minLength: 1, maxLength: 8 }), fc.boolean())
  .map(([stretches, areBoundsFixed]) => {
    const turns = stretches.flat();
    return areBoundsFixed
      ? turns.map((turn) => ({ ...turn, bounds: turns[0]?.bounds ?? turn.bounds }))
      : turns;
  });
const agreedTime = fc.integer({ min: 0, max: 6 }).map((minutes) => minutes * MINUTE_MS);

const keptWithPlaces = (open: number): KeptPlaces =>
  KeptPlacesSchema.parse({
    open,
    lastReading: { at: START_MS, reading: { kind: "unread", why: "just started" } },
    agreement: { on: "unread", since: START_MS },
  });

function takeTurns(turns: readonly Turn[], agreeForMs: number, first?: KeptPlaces): Taken[] {
  let nowMs = START_MS;
  let kept = first;
  let lastCheckOutOfTimeAt: Instant | undefined;
  return turns.map((turn) => {
    nowMs += turn.gapMs;
    const now = InstantSchema.parse(nowMs);
    if (turn.hasCheckOutOfTime) lastCheckOutOfTimeAt = now;
    const conditions: ConditionsOfPlaces = {
      bounds: turn.bounds,
      limits: { maxLoadPerProcessor: MAX_LOAD, minFreeBytes: MIN_FREE_BYTES, agreeForMs },
      lastCheckOutOfTimeAt,
      doesStreamWait: turn.doesStreamWait,
    };
    const before = kept;
    kept = keepPlacesAfterReading(before, turn.reading, now, conditions);
    return { ...turn, now, before, after: kept };
  });
}

const isWithinLimits = ({ reading }: Turn) =>
  reading.kind === "read" && reading.loadPerProcessor <= MAX_LOAD && reading.freeBytes >= MIN_FREE_BYTES;
const isOverSomeLimit = (turn: Turn) => turn.reading.kind === "read" && !isWithinLimits(turn);

function agreedBeforeMs(taken: readonly Taken[], index: number, agrees: (turn: Turn) => boolean): number {
  const last = taken[index];
  let first = index;
  while (first > 0) {
    const [earlier, later] = [taken[first - 1], taken[first]];
    if (!earlier || !later || !agrees(earlier)) break;
    if (later.gapMs < 0 || later.gapMs > LONGEST_GAP_BETWEEN_READINGS_MS) break;
    first -= 1;
    if (earlier.before !== undefined && earlier.before.open !== earlier.after.open) break;
  }
  return (last?.now ?? 0) - (taken[first]?.now ?? 0);
}

type Seen = { rose: number; fell: number; atTheLowest: number; broughtWithinBounds: number };

function expectMoveThatReadingsAgreeOn(
  taken: readonly Taken[],
  index: number,
  moved: number,
  agreeForMs: number,
): void {
  const agrees = moved > 0 ? isWithinLimits : isOverSomeLimit;
  const agreedMs = agreedBeforeMs(taken, index, agrees);
  expect(Math.abs(moved)).toBe(1);
  expect(taken[index]).toSatisfy(agrees);
  expect(agreedMs).toBeGreaterThan(0);
  expect(agreedMs).toBeGreaterThanOrEqual(agreeForMs);
  if (moved > 0) expect(taken[index]?.doesStreamWait).toBe(true);
}

function expectPlacesOfTurn(taken: readonly Taken[], index: number, agreeForMs: number, seen: Seen): void {
  const turn = taken[index];
  if (turn === undefined) return;
  const { bounds, reading, before, after } = turn;
  expect(after.open).toBeGreaterThanOrEqual(bounds.lowest);
  expect(after.open).toBeLessThanOrEqual(bounds.highest);
  if (reading.kind === "unread" || before === undefined) {
    expect(after.open).toBe(bounds.lowest);
    seen.atTheLowest += 1;
  } else if (before.open < bounds.lowest || before.open > bounds.highest) {
    expect(after.open).toBe(before.open < bounds.lowest ? bounds.lowest : bounds.highest);
    seen.broughtWithinBounds += 1;
  } else if (after.open !== before.open) {
    expectMoveThatReadingsAgreeOn(taken, index, after.open - before.open, agreeForMs);
    seen[after.open > before.open ? "rose" : "fell"] += 1;
  }
}

describe("over any readings, waits, checks out of time and changes of bounds, the open places", () => {
  it("are never outside the bounds, move by one at most but for an unread machine and changed bounds, and only when more than one reading of the agreed time says so", async () => {
    const seen: Seen = { rose: 0, fell: 0, atTheLowest: 0, broughtWithinBounds: 0 };
    await fc.assert(
      fc.property(manyTurns, agreedTime, (turns, agreeForMs) => {
        const taken = takeTurns(turns, agreeForMs);
        for (const index of taken.keys()) expectPlacesOfTurn(taken, index, agreeForMs, seen);
      }),
      { numRuns: 500, seed: 1 },
    );
    for (const times of Object.values(seen)) expect(times).toBeGreaterThan(0);
  });

  it("never move while readings alternate around a limit", async () => {
    const bounds = { lowest: 1, highest: 9 };
    const over = fc.oneof(loaded, shortOfMemory);
    const pairs = fc.array(fc.tuple(turnsOf(fitting, bounds), turnsOf(over, bounds)), { maxLength: 40 });
    await fc.assert(
      fc.property(pairs, agreedTime, fc.integer({ min: 1, max: 9 }), (turns, agreeForMs, open) => {
        for (const { after } of takeTurns(turns.flat(), agreeForMs, keptWithPlaces(open))) {
          expect(after.open).toBe(open);
        }
      }),
    );
  });

  it("never fall for load alone, with memory free and no check out of time", async () => {
    const bounds = { lowest: 1, highest: 9 };
    const turnsWithoutLateCheck = fc.array(
      turnsOf(fc.oneof({ weight: 5, arbitrary: loaded }, fitting), bounds).map((turn) => ({
        ...turn,
        hasCheckOutOfTime: false,
      })),
      { maxLength: 60 },
    );
    await fc.assert(
      fc.property(
        turnsWithoutLateCheck,
        agreedTime,
        fc.integer({ min: 1, max: 9 }),
        (turns, agreeForMs, open) => {
          let places = open;
          for (const { after } of takeTurns(turns, agreeForMs, keptWithPlaces(open))) {
            expect(after.open).toBeGreaterThanOrEqual(places);
            places = after.open;
          }
        },
      ),
    );
  });

  it("fall under load by no more than one place for each check that ran out of time", async () => {
    const bounds = { lowest: 1, highest: 9 };
    const underLoad = fc.array(
      turnsOf(loaded, bounds).map((turn) => ({ ...turn, gapMs: MINUTE_MS })),
      { maxLength: 60 },
    );
    let falls = 0;
    await fc.assert(
      fc.property(underLoad, agreedTime, (turns, agreeForMs) => {
        const taken = takeTurns(turns, agreeForMs, keptWithPlaces(9));
        const checks = turns.filter(({ hasCheckOutOfTime }) => hasCheckOutOfTime).length;
        const fallen = 9 - (taken.at(-1)?.after.open ?? 9);
        expect(fallen).toBeLessThanOrEqual(checks);
        falls += fallen;
      }),
    );
    expect(falls).toBeGreaterThan(0);
  });
});
