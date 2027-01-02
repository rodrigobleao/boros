import { ABSENT, evolve, isOpen, type StreamState } from "@boros/kernel";
import { plan, policy, walk } from "@boros/kernel/testing";
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { StoredEvent } from "../../ports.ts";
import { canBeChanged, listObjectsHeldIn } from "../../testing/store-log-in-parts-contract.ts";
import { opened, planned, stored } from "../../testing/stored.ts";
import { stateOf } from "../history.ts";
import { extendHistoryWithItsState } from "../history-with-state.ts";

const STARTED = { type: "PlanningStarted", route: { runtime: "fake" } };

const eventAt = (sequence: number, body: unknown): StoredEvent => stored("books", sequence, sequence, body);

const lives = fc
  .tuple(plan, policy, fc.array(fc.nat(), { minLength: 1, maxLength: 40 }))
  .map(([steps, limits, picks]) =>
    walk(steps, limits, picks, true)
      .flatMap(({ events }) => events)
      .map((body, index) => eventAt(index + 1, body)),
  );

const sizesOfParts = fc.array(fc.integer({ min: 0, max: 5 }), { minLength: 1, maxLength: 12 });

function cutInParts(whole: readonly StoredEvent[], sizes: readonly number[]): StoredEvent[][] {
  let from = 0;
  const parts = sizes.map((size) => {
    from += size;
    return whole.slice(from - size, from);
  });
  return [...parts, whole.slice(from)];
}

function foldFromFirstEvent(events: readonly StoredEvent[]): StreamState {
  let state: StreamState = ABSENT;
  for (const { body } of events) state = evolve(state, body);
  return state;
}

describe("a history that is extended part by part", () => {
  it("has after each part the events and the state of the log read at once until there", async () => {
    const reached = { emptyParts: 0, partsOfOneEvent: 0, ended: 0, open: 0 };
    await fc.assert(
      fc.property(lives, sizesOfParts, (whole, sizes) => {
        let history: readonly StoredEvent[] = [];
        let read = 0;
        for (const part of cutInParts(whole, sizes)) {
          history = extendHistoryWithItsState(history, part);
          read += part.length;
          const untilHere = whole.slice(0, read);
          expect(history).toEqual(untilHere);
          expect(stateOf(history)).toEqual(foldFromFirstEvent(untilHere));
          reached.emptyParts += Number(part.length === 0 && read > 0);
          reached.partsOfOneEvent += Number(part.length === 1 && read > 1);
        }
        expect(history).toHaveLength(whole.length);
        reached[isOpen(stateOf(history)) ? "open" : "ended"] += 1;
      }),
    );
    for (const times of Object.values(reached)) expect(times).toBeGreaterThan(0);
  });

  it("gives nothing that can be changed, neither in the history nor in its state, at any depth", async () => {
    let madeByTheFold = 0;
    await fc.assert(
      fc.property(lives, fc.nat({ max: 10 }), (whole, size) => {
        const first = extendHistoryWithItsState([], whole.slice(0, size));
        const history = extendHistoryWithItsState(first, whole.slice(size));
        const state = stateOf(history);
        const ofHistory = new Set(listObjectsHeldIn(history));
        const ofState = listObjectsHeldIn(state);
        madeByTheFold += ofState.filter((held) => held !== state && !ofHistory.has(held)).length;
        expect([...ofHistory, ...ofState].filter(canBeChanged)).toEqual([]);
      }),
    );
    expect(madeByTheFold).toBeGreaterThan(0);
  });

  it("is the same history when nothing was added", () => {
    const history = extendHistoryWithItsState([], [eventAt(1, opened)]);
    expect(extendHistoryWithItsState(history, [])).toBe(history);
  });

  it("leaves as they were the shorter history and the list of what was added", () => {
    const shorter = extendHistoryWithItsState([], [eventAt(1, opened)]);
    const added = [eventAt(2, STARTED)];
    extendHistoryWithItsState(shorter, added);
    added.push(eventAt(3, STARTED));
    expect(added).toHaveLength(2);
    expect(shorter).toEqual([eventAt(1, opened)]);
    expect(stateOf(shorter)).toEqual(foldFromFirstEvent([eventAt(1, opened)]));
  });
});

describe("a history that was made by hand or cut from another", () => {
  it("has the state of the events it holds when it is asked, also after it was changed", () => {
    const byHand = [eventAt(1, opened)];
    expect(stateOf(byHand)).toEqual(foldFromFirstEvent([eventAt(1, opened)]));
    byHand.push(eventAt(2, STARTED));
    expect(stateOf(byHand)).toEqual(foldFromFirstEvent([eventAt(1, opened), eventAt(2, STARTED)]));
  });

  it("has the state of its own events when it was cut from one that keeps its state", () => {
    const whole = extendHistoryWithItsState([], [eventAt(1, opened), eventAt(2, STARTED)]);
    expect(stateOf(whole.slice(0, 1))).toEqual(foldFromFirstEvent([eventAt(1, opened)]));
  });

  it.each([{ added: [] }, { added: [eventAt(2, STARTED)] }])(
    "is copied before it is frozen and extended with $added.length events, so a later change of it reaches no state",
    ({ added }) => {
      const byHand = [eventAt(1, planned())];
      const extended = extendHistoryWithItsState(byHand, added);
      const all = [eventAt(1, planned()), ...added];
      byHand.pop();
      expect(byHand).toEqual([]);
      expect(extended).toEqual(all);
      expect(stateOf(extended)).toEqual(foldFromFirstEvent(all));
      expect(listObjectsHeldIn(extended).filter(canBeChanged)).toEqual([]);
    },
  );
});
