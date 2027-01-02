import { describe, expect, it } from "vitest";
import type { StreamId } from "../../shared/ids.ts";
import { TEST_POLICY } from "../../testing/arbitraries.ts";
import {
  originNamed,
  type StreamKeptWithLog,
  streamWithoutEvents,
  tellStreamAt,
} from "../../testing/streams-with-logs.ts";
import {
  changed,
  NAMED_CHANGES,
  ONE_STEP,
  passed,
  ran,
  rebasedAs,
  sealed,
  start,
} from "../../testing/telling.ts";
import { commitNumber, instantAt } from "../../testing/walk.ts";
import { linesOfStreamsReadyToEnter } from "../entry-line.ts";

const SHOP = originNamed("acme", "shop");
const NOW = instantAt(100);
const NONE: ReadonlySet<StreamId> = new Set();
const plan = { type: "PlanStream", intent: "a request", plan: ONE_STEP };
const upToTheLine = [plan, start, ran, passed, sealed, changed(NAMED_CHANGES.text)];

const readyAt = (id: string, instant: number) =>
  tellStreamAt(TEST_POLICY, streamWithoutEvents(id, SHOP), instant, ...upToTheLine);
const rebasedSince = (stream: StreamKeptWithLog) =>
  tellStreamAt(TEST_POLICY, stream, 30, rebasedAs(commitNumber(8)));
const idsOf = (...streams: StreamKeptWithLog[]) => new Set(streams.map(({ id }) => id));

function orderOf(streams: readonly StreamKeptWithLog[], underWay = NONE, back?: ReadonlySet<StreamId>) {
  const lines = linesOfStreamsReadyToEnter(streams, NOW, underWay, back);
  return lines.flatMap(({ first, behind }) => [first, ...behind]);
}

describe("a stream that came back to the line after it waited outside of it", () => {
  const back = rebasedSince(readyAt("back", 10));
  const [begun, earlier] = [readyAt("begun", 20), readyAt("earlier", 5)];
  const streams = [back, begun, earlier];

  it("stands behind the one under way, in the order they became ready, though its log shows that its integration went on", () => {
    expect(orderOf(streams, idsOf(begun))).toEqual(["back", "begun", "earlier"]);
    expect(orderOf(streams, idsOf(begun), idsOf(back))).toEqual(["begun", "earlier", "back"]);
  });

  it("is the first again once its own integration is under way", () => {
    expect(orderOf(streams, idsOf(back), idsOf(back))).toEqual(["back", "earlier", "begun"]);
  });

  it("takes its turn among others that came back by the instant each became ready", () => {
    const later = rebasedSince(readyAt("later", 15));
    expect(orderOf([later, back], NONE, idsOf(back, later))).toEqual(["back", "later"]);
    expect(orderOf([later, back], NONE, idsOf(back))).toEqual(["later", "back"]);
  });
});
