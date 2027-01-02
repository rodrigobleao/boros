import { describe, expect, it } from "vitest";
import { StreamIdSchema } from "../../shared/ids.ts";
import { TEST_POLICY } from "../../testing/arbitraries.ts";
import { originNamed, streamWithoutEvents, tellStreamAt } from "../../testing/streams-with-logs.ts";
import {
  changed,
  NAMED_CHANGES,
  ONE_STEP,
  passed,
  planned,
  ran,
  rebasedAs,
  resume,
  sealed,
  start,
  told,
} from "../../testing/telling.ts";
import { commitNumber, instantAt } from "../../testing/walk.ts";
import { linesOfStreamsReadyToEnter } from "../entry-line.ts";
import { placesHeld, selectStartable, waitingForPlace } from "../schedule.ts";

const NOW = instantAt(100);
const NOTHING_UNDER_WAY = new Set<never>();
const readyToEnter = [
  { type: "PlanStream", intent: "a request", plan: ONE_STEP },
  start,
  ran,
  passed,
  sealed,
  changed(NAMED_CHANGES.text),
];
const takenUpAgainWithGatesDue = [
  rebasedAs(commitNumber(8)),
  { type: "ReportEffectFailure", ask: 0, why: "the remote did not answer" },
  resume,
];

const policyWithPlaces = (places: number) => ({ ...TEST_POLICY, maxConcurrentStreams: places });

function readyStream(id: string, instant: number, ...later: object[]) {
  const absent = streamWithoutEvents(id, originNamed("acme", "shop"));
  return tellStreamAt(TEST_POLICY, absent, instant, ...readyToEnter, ...later);
}

const gatesDue = (id: string, instant: number) => readyStream(id, instant, ...takenUpAgainWithGatesDue);
const neverStarted = { id: StreamIdSchema.parse("never-started"), state: planned() };
const atWork = { id: StreamIdSchema.parse("at-work"), state: told(TEST_POLICY, planned(), start).after };

const behindFirstOf = (streams: readonly ReturnType<typeof readyStream>[]) =>
  new Set(linesOfStreamsReadyToEnter(streams, NOW, NOTHING_UNDER_WAY).flatMap(({ behind }) => behind));

describe("the streams that wait in the line behind the first", () => {
  it.each([1, 2, 5])(
    "leave another stream to start when they are as many as the %i places of the policy, and so do those with their gates still to run",
    (places) => {
      const limits = policyWithPlaces(places);
      const readyAtTheTrunk = Array.from({ length: places }, (_, index) => readyStream(`w${index}`, 20));
      const readyWithGatesDue = Array.from({ length: places }, (_, index) => gatesDue(`w${index}`, 20));
      for (const waiting of [readyAtTheTrunk, readyWithGatesDue]) {
        const behind = new Set(waiting.map(({ id }) => id));
        const streams = [...waiting, neverStarted];
        expect(behindFirstOf([readyStream("first", 10), ...waiting])).toEqual(behind);
        expect(selectStartable(streams, limits, NOW, behind)).toEqual([neverStarted.id]);
        expect(selectStartable(streams, limits, NOW)).toEqual([]);
      }
    },
  );

  it("hold no place and wait for none, though they were created before the stream that holds it", () => {
    const waiting = gatesDue("waiting", 20);
    const streams = [waiting, atWork];
    const behind = new Set([waiting.id]);
    const limits = policyWithPlaces(1);
    expect(waiting.state).toMatchObject({ status: "reverifying", awaits: "gates" });
    expect(placesHeld(streams, limits, NOW, NOTHING_UNDER_WAY, behind)).toEqual([atWork.id]);
    expect(waitingForPlace(streams, limits, NOW, NOTHING_UNDER_WAY, behind)).toEqual([]);
    expect(waitingForPlace([atWork, waiting], limits, NOW, NOTHING_UNDER_WAY, behind)).toEqual([]);
    expect(placesHeld(streams, limits, NOW, NOTHING_UNDER_WAY)).toEqual([waiting.id]);
    expect(waitingForPlace([atWork, waiting], limits, NOW, NOTHING_UNDER_WAY)).toEqual([waiting.id]);
  });
});

describe("the first of the line, when its gates are due", () => {
  it("holds a place that no other stream starts in, and waits for one while every place is taken", () => {
    const [first, waiting] = [gatesDue("first", 10), gatesDue("waiting", 20)];
    const behind = behindFirstOf([first, waiting]);
    const limits = policyWithPlaces(1);
    expect(behind).toEqual(new Set([waiting.id]));
    expect(placesHeld([waiting, first], limits, NOW, NOTHING_UNDER_WAY, behind)).toEqual([first.id]);
    expect(selectStartable([waiting, first, neverStarted], limits, NOW, behind)).toEqual([]);
    const underWay = new Set([atWork.id]);
    expect(waitingForPlace([waiting, first, atWork], limits, NOW, underWay, behind)).toEqual([first.id]);
  });
});
