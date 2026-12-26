import { describe, expect, it } from "vitest";
import { foldChangesOfNameIntoParks } from "./history.ts";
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
