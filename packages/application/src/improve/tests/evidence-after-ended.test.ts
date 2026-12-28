import { InstantSchema, MS_PER_DAY } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { TEST_PROJECT } from "../../testing/fakes.ts";
import { historyOfBodies, parked, planned } from "../../testing/stored.ts";
import { evidenceOf } from "../evidence.ts";

const NOW = InstantSchema.parse(30 * MS_PER_DAY + 5_000);
const SINCE = 23 * MS_PER_DAY;

const resumed = { type: "StreamResumed" };
const parkedAfter = (name: string) => ({
  ...parked(`The stream ${name} is parked.`, "after_ended"),
  cameAfter: name,
});

const parksToldOf = (...bodies: (readonly [number, unknown])[]) =>
  evidenceOf(TEST_PROJECT.id, [historyOfBodies("maps", bodies)], NOW).facts.filter((fact) =>
    fact.startsWith("parked: "),
  );

describe("what boros measured of a stream parked for the end of one it was to come after", () => {
  it("counts the park once when it names another stream later, and says the name it gives now", () => {
    expect(
      parksToldOf(
        [SINCE, planned()],
        [SINCE + 10, parkedAfter("books")],
        [SINCE + 20, parkedAfter("prices")],
        [SINCE + 30, parkedAfter("orders")],
      ),
    ).toEqual(["parked: maps, after_ended » 1 time. The last time: The stream orders is parked."]);
  });

  it("counts one more park when the stream was taken up in between", () => {
    expect(
      parksToldOf(
        [SINCE, planned()],
        [SINCE + 10, parkedAfter("books")],
        [SINCE + 20, parkedAfter("prices")],
        [SINCE + 30, resumed],
        [SINCE + 40, parkedAfter("books")],
        [SINCE + 50, parkedAfter("orders")],
      ),
    ).toEqual(["parked: maps, after_ended » 2 times. The last time: The stream orders is parked."]);
  });

  it("tells nothing of a park from before its days that only names another stream in them", () => {
    expect(
      parksToldOf(
        [SINCE - 20, planned()],
        [SINCE - 10, parkedAfter("books")],
        [SINCE + 10, parkedAfter("prices")],
      ),
    ).toEqual([]);
  });

  it("ranks the park by when the stream stopped, and not by when it named another", () => {
    const renamed = historyOfBodies("maps", [
      [SINCE, planned()],
      [SINCE + 10, parkedAfter("books")],
      [SINCE + 30, parkedAfter("prices")],
    ]);
    const other = historyOfBodies("sales", [
      [SINCE, planned()],
      [SINCE + 20, parked("No.")],
    ]);
    const facts = evidenceOf(TEST_PROJECT.id, [renamed, other], NOW).facts;
    expect(facts.filter((fact) => fact.startsWith("parked: "))).toEqual([
      "parked: sales, attempts_exhausted » 1 time. The last time: No.",
      "parked: maps, after_ended » 1 time. The last time: The stream prices is parked.",
    ]);
  });

  it("still tells the cancel of its owner on top of that park as a park of its own", () => {
    expect(
      parksToldOf(
        [SINCE, planned()],
        [SINCE + 10, parkedAfter("books")],
        [SINCE + 20, parked("The feature was dropped.", "cancelled")],
      ),
    ).toEqual([
      "parked: maps, cancelled » 1 time. The last time: The feature was dropped.",
      "parked: maps, after_ended » 1 time. The last time: The stream books is parked.",
    ]);
  });
});
