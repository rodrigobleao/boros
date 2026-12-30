import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { type StreamId, StreamIdSchema } from "../../shared/ids.ts";
import type { StreamState } from "../../state/state.ts";
import { TEST_POLICY } from "../../testing/arbitraries.ts";
import { planned, reviewing, start, told } from "../../testing/telling.ts";
import { instantAt } from "../../testing/walk.ts";
import { placesHeld, selectStartable, waitingForPlace } from "../schedule.ts";

const NOW = instantAt(0);
const NONE = new Set<never>();
const HIGHEST = 5;
const POLICY = { ...TEST_POLICY, maxConcurrentStreams: HIGHEST };
const READY = planned(POLICY);
const RUNNING = told(POLICY, READY, start).after;
const REVIEWING = reviewing(POLICY);

type Walker = { readonly id: StreamId; state: StreamState; isUnderWay: boolean };

const walkersOf = (...states: StreamState[]): Walker[] =>
  states.map((state, index) => ({ id: StreamIdSchema.parse(`stream-${index}`), state, isUnderWay: false }));

const idsUnderWay = (walkers: readonly Walker[]) =>
  new Set(walkers.filter(({ isUnderWay }) => isUnderWay).map(({ id }) => id));

describe("the places, told how many are open", () => {
  const [first, second, third] = walkersOf(RUNNING, RUNNING, RUNNING).map(({ id }) => id);
  const running = walkersOf(RUNNING, RUNNING, RUNNING);

  it("are as many as are open, and as many as the policy says when nobody tells", () => {
    expect(placesHeld(running, POLICY, NOW, NONE, NONE, 2)).toEqual([first, second]);
    expect(waitingForPlace(running, POLICY, NOW, NONE, NONE, 2)).toEqual([third]);
    const ofTwo = { ...POLICY, maxConcurrentStreams: 2 };
    expect(placesHeld(running, ofTwo, NOW, NONE)).toEqual([first, second]);
    expect(waitingForPlace(running, ofTwo, NOW, NONE)).toEqual([third]);
    const ready = walkersOf(READY, READY, READY);
    expect(selectStartable(ready, POLICY, NOW, NONE, 2)).toEqual([first, second]);
    expect(selectStartable(ready, ofTwo, NOW)).toEqual([first, second]);
  });

  it("stay with the streams whose work is under way when the number falls under them, and no other gets one", () => {
    const [one, two] = [StreamIdSchema.parse("stream-1"), StreamIdSchema.parse("stream-2")];
    const underWay = new Set([one, two]);
    expect(placesHeld(running, POLICY, NOW, underWay, NONE, 1)).toEqual([one, two]);
    expect(waitingForPlace(running, POLICY, NOW, underWay, NONE, 1)).toEqual([first]);
    expect(selectStartable([...running, ...walkersOf(READY)], POLICY, NOW, NONE, 1)).toEqual([]);
  });

  it("go to another stream only once fewer are held than are open", () => {
    const [working, , waits] = walkersOf(RUNNING, RUNNING, READY);
    if (!working || !waits) throw new Error("the streams of the test are missing");
    expect(selectStartable([working, waits], POLICY, NOW, NONE, 1)).toEqual([]);
    expect(selectStartable([working, waits], POLICY, NOW, NONE, 2)).toEqual([waits.id]);
  });
});

function endOrBeginWork(walker: Walker, waiting: readonly StreamId[]): void {
  if (walker.isUnderWay) {
    walker.isUnderWay = false;
    walker.state = walker.state === RUNNING ? REVIEWING : READY;
  } else if (walker.state !== READY && !waiting.includes(walker.id)) {
    walker.isUnderWay = true;
  }
}

type Seen = { heldOverTheOpen: number; waited: number };

function startThoseThatMay(walkers: readonly Walker[], open: number): void {
  const startable = new Set(selectStartable(walkers, POLICY, NOW, NONE, open));
  for (const walker of walkers.filter(({ id }) => startable.has(id))) walker.state = RUNNING;
}

function expectPlacesOfWalkers(walkers: readonly Walker[], open: number, seen: Seen): StreamId[] {
  const underWay = idsUnderWay(walkers);
  const held = placesHeld(walkers, POLICY, NOW, underWay, NONE, open);
  const waiting = waitingForPlace(walkers, POLICY, NOW, underWay, NONE, open);
  const areSomeReady = walkers.some(({ state }) => state === READY);
  expect(held.length).toBeLessThanOrEqual(HIGHEST);
  expect(held).toEqual(expect.arrayContaining([...underWay]));
  if (held.length > underWay.size) expect(held.length).toBeLessThanOrEqual(open);
  if (waiting.length > 0) expect(held.length).toBeGreaterThanOrEqual(open);
  if (areSomeReady) expect(held.length + waiting.length).toBeGreaterThanOrEqual(open);
  if (held.length > open) seen.heldOverTheOpen += 1;
  if (waiting.length > 0) seen.waited += 1;
  return waiting;
}

describe("streams at work while the number of open places moves", () => {
  it("never hold more places than the highest number, keep theirs until their work ends, and have no fewer than the lowest given or free while work waits", async () => {
    const seen: Seen = { heldOverTheOpen: 0, waited: 0 };
    const turn = fc.record({ open: fc.integer({ min: 2, max: HIGHEST }), pick: fc.nat({ max: 8 }) });
    await fc.assert(
      fc.property(fc.array(turn, { minLength: 30, maxLength: 90 }), (turns) => {
        const walkers = walkersOf(...Array.from({ length: 9 }, () => READY));
        for (const { open, pick } of turns) {
          startThoseThatMay(walkers, open);
          const waiting = expectPlacesOfWalkers(walkers, open, seen);
          for (const walker of walkers.slice(pick, pick + 1)) endOrBeginWork(walker, waiting);
        }
      }),
    );
    expect(seen.heldOverTheOpen).toBeGreaterThan(0);
    expect(seen.waited).toBeGreaterThan(0);
  });
});
