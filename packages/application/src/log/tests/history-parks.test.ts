import { describe, expect, it } from "vitest";
import { historyOfBodies, parked, planned } from "../../testing/stored.ts";
import { foldChangesOfNameIntoParks, stoppedOf } from "../history.ts";

const DETAIL = "The stream books is parked.";
const resumed = { type: "StreamResumed" };
const cancelled = parked("The feature was dropped.", "cancelled");
const parkedBehind = (chainRoot: string) => ({
  ...parked(DETAIL, "after_ended"),
  cameAfter: "books",
  chainRoot,
});

describe("the parks of a stream that was parked again only to name another first of its chain", () => {
  it("are one, from when it stopped, with the last name, and what came after it stays as it was", () => {
    const folded = foldChangesOfNameIntoParks(
      historyOfBodies("maps", [
        [10, planned()],
        [20, parkedBehind("prices")],
        [30, parkedBehind("orders")],
        [40, resumed],
        [50, parkedBehind("prices")],
        [60, cancelled],
      ]),
    );

    expect(folded.map(({ meta, body }) => [meta.occurredAt, body])).toStrictEqual([
      [10, planned()],
      [20, parkedBehind("orders")],
      [40, resumed],
      [50, parkedBehind("prices")],
      [60, cancelled],
    ]);
  });
});

describe("the moment a stream stopped, of one that was parked again only to name another", () => {
  const parkedTwice = [
    [10, planned()],
    [20, parkedBehind("prices")],
    [30, parkedBehind("orders")],
  ] as const;

  it.each([
    { until: "it was named another", later: [], at: 20 },
    { until: "it was named a third", later: [[40, parkedBehind("pens")]], at: 20 },
    {
      until: "it was taken up again and parked once more, and named another then too",
      later: [
        [40, resumed],
        [50, parkedBehind("prices")],
        [60, parkedBehind("orders")],
      ],
      at: 50,
    },
  ] as const)("is when it was parked and not when the name changed, once $until", ({ later, at }) => {
    const stopped = stoppedOf(historyOfBodies("maps", [...parkedTwice, ...later]));
    expect(stopped).toMatchObject({ reason: "after_ended", at });
  });

  it("is when its owner cancelled it, once that came after both parks", () => {
    const stopped = stoppedOf(historyOfBodies("maps", [...parkedTwice, [40, cancelled]]));
    expect(stopped).toStrictEqual({ reason: "cancelled", at: 40, revisits: 0 });
  });
});

describe("a parked stream that was told another name for one it comes after", () => {
  const replaced = { type: "AfterReplaced", replaced: "books", replacement: "books-again" };
  const parkedThenTold = [
    [10, planned()],
    [20, parkedBehind("prices")],
    [30, replaced],
  ] as const;

  it("stopped when it was parked, and not when it was told", () => {
    const stopped = stoppedOf(historyOfBodies("maps", parkedThenTold));
    expect(stopped).toStrictEqual({ reason: "after_ended", at: 20, revisits: 0 });
  });

  it("is parked once when it is parked again for the new name, and keeps what it was told", () => {
    const history = historyOfBodies("maps", [...parkedThenTold, [40, parkedBehind("orders")]]);
    expect(stoppedOf(history)).toStrictEqual({ reason: "after_ended", at: 20, revisits: 0 });
    expect(
      foldChangesOfNameIntoParks(history).map(({ meta, body }) => [meta.occurredAt, body]),
    ).toStrictEqual([
      [10, planned()],
      [20, parkedBehind("orders")],
      [30, replaced],
    ]);
  });
});
