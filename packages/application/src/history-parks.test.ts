import { describe, expect, it } from "vitest";
import { foldChangesOfNameIntoParks, stoppedOf } from "./history.ts";
import { historyOfBodies, parked, planned } from "./testing/stored.ts";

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
    expect(
      foldChangesOfNameIntoParks(history).map(({ meta, body }) => [meta.occurredAt, body]),
    ).toStrictEqual([
      [10, planned()],
      [20, parkedBehind("orders")],
      [30, replaced],
    ]);
  });
});
