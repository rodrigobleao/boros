import { evolve } from "@boros/kernel";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { StoredEvent } from "../../ports.ts";
import { opened, stored } from "../../testing/stored.ts";
import { stateOf } from "../history.ts";
import { extendHistoryWithItsState } from "../history-with-state.ts";

vi.mock("@boros/kernel", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@boros/kernel")>();
  return { ...actual, evolve: vi.fn(actual.evolve) };
});

beforeEach(() => {
  vi.mocked(evolve).mockClear();
});

const eventAt = (sequence: number, body: unknown): StoredEvent => stored("books", sequence, sequence, body);

const OPENED = eventAt(1, opened);
const STARTED = eventAt(2, { type: "PlanningStarted", route: { runtime: "fake" } });
const TAKEN_UP = eventAt(3, { type: "StreamResumed" });

function takeEventsApplied(): unknown[] {
  const applied = vi.mocked(evolve).mock.calls.map(([, event]) => event);
  vi.mocked(evolve).mockClear();
  return applied;
}

describe("the events applied for the state of a history", () => {
  it("are only the added ones when it is extended, and none when it is asked again or nothing was added", () => {
    const kept = extendHistoryWithItsState([], [OPENED, STARTED]);
    stateOf(kept);
    expect(takeEventsApplied()).toEqual([OPENED.body, STARTED.body]);

    const longer = extendHistoryWithItsState(kept, [TAKEN_UP]);
    stateOf(longer);
    expect(takeEventsApplied()).toEqual([TAKEN_UP.body]);

    stateOf(longer);
    stateOf(extendHistoryWithItsState(longer, []));
    stateOf(kept);
    expect(takeEventsApplied()).toEqual([]);
  });

  it("are all of them, from the first one, at each asking about a history made by hand", () => {
    const byHand = [OPENED, STARTED];
    stateOf(byHand);
    stateOf(byHand);
    expect(takeEventsApplied()).toEqual([OPENED.body, STARTED.body, OPENED.body, STARTED.body]);
  });
});
