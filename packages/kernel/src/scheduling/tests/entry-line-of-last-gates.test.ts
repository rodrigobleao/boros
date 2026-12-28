import { describe, expect, it } from "vitest";
import { StreamIdSchema } from "../../shared/ids.ts";
import { TEST_POLICY } from "../../testing/arbitraries.ts";
import { originNamed, streamWithoutEvents, tellStreamAt } from "../../testing/streams-with-logs.ts";
import {
  changed,
  gatesNext,
  NAMED_CHANGES,
  ONE_STEP,
  passed,
  planned,
  ran,
  refusedForGood,
  resume,
  sealed,
  start,
} from "../../testing/telling.ts";
import { instantAt } from "../../testing/walk.ts";
import { linesOfStreamsReadyToEnter } from "../entry-line.ts";
import { placesHeld, selectStartable } from "../schedule.ts";

const NOTHING_UNDER_WAY = new Set<never>();
const NOW = instantAt(100);
const ONE_PLACE = { ...TEST_POLICY, maxConcurrentStreams: 1 };
const plan = { type: "PlanStream", intent: "a request", plan: ONE_STEP };
const readyToEnter = [plan, start, ran, passed, sealed, changed(NAMED_CHANGES.text)];
const failed = { type: "ReportEffectFailure", ask: 0, why: "the disk is full" };

function joinLineAt(id: string, instant: number) {
  const absent = streamWithoutEvents(id, originNamed("acme", "shop"));
  return tellStreamAt(TEST_POLICY, absent, instant, ...readyToEnter);
}

const lineOf = (streams: readonly ReturnType<typeof joinLineAt>[]) =>
  linesOfStreamsReadyToEnter(streams, NOTHING_UNDER_WAY).map(({ first, behind }) => [first, ...behind]);

describe("a stream at its last gates before the trunk", () => {
  it("keeps its turn from the trunk to its gates and back, and the instant it joined the line at", () => {
    const [first, second] = [joinLineAt("first", 10), joinLineAt("second", 20)];
    const proving = tellStreamAt(TEST_POLICY, first, 30, gatesNext);
    const backAtTrunk = tellStreamAt(TEST_POLICY, proving, 40, passed);
    expect([proving.state.status, backAtTrunk.state.status]).toEqual(["proving", "integrating"]);
    for (const same of [first, proving, backAtTrunk]) {
      expect(lineOf([second, same])).toEqual([["first", "second"]]);
    }
    const joinedLater = tellStreamAt(TEST_POLICY, joinLineAt("later", 25), 26, gatesNext, failed, resume);
    expect(joinedLater.state.status).toBe("proving");
    expect(lineOf([joinedLater, second])).toEqual([["second", "later"]]);
  });

  it("leaves the line when they refuse its change, and the next one is first", () => {
    const refused = tellStreamAt(TEST_POLICY, joinLineAt("first", 10), 30, gatesNext, ...refusedForGood);
    expect(refused.state.status).toBe("ready");
    expect(lineOf([refused, joinLineAt("second", 20)])).toEqual([["second"]]);
  });

  it("holds a place, since its gates run on this machine", () => {
    const proving = tellStreamAt(TEST_POLICY, joinLineAt("first", 10), 30, gatesNext);
    const neverStarted = { id: StreamIdSchema.parse("never-started"), state: planned() };
    const streams = [proving, neverStarted];
    expect(placesHeld(streams, ONE_PLACE, NOW, NOTHING_UNDER_WAY)).toEqual([proving.id]);
    expect(selectStartable(streams, ONE_PLACE, NOW)).toEqual([]);
  });
});
