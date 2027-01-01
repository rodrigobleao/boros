import { describe, expect, it } from "vitest";
import { describeStoreGivenUp, describeStoreGivenUpForRecord } from "../store-given-up.ts";

const PATH = "/data/boros.db.given-up";
const OPENING =
  "The store of that version is kept at /data/boros.db.given-up, and the store that was put back lacks this of it:";

describe("what is said of a store given up", () => {
  it("is where it is kept, and that nothing is missing", () => {
    const said =
      "The store of that version is kept at /data/boros.db.given-up, and the store that was put back lacks nothing that was asked, recorded or done in it.";

    expect(describeStoreGivenUp({ path: PATH, lost: [] })).toBe(said);
    expect(describeStoreGivenUpForRecord({ path: PATH, lost: [] })).toBe(said);
  });

  it("is each thing that is missing, on a line of its own", () => {
    const lost = ['the request of the stream "one"', '2 events of the stream "one"'];
    const said = [OPENING, '- the request of the stream "one"', '- 2 events of the stream "one"'].join("\n");

    expect(describeStoreGivenUp({ path: PATH, lost })).toBe(said);
    expect(describeStoreGivenUpForRecord({ path: PATH, lost })).toBe(said);
  });

  it("is cut for the record after a thousand characters of things, and says how many more there are", () => {
    const lost = ["a".repeat(400), "b".repeat(600), "c", "d"];

    expect(describeStoreGivenUpForRecord({ path: PATH, lost })).toBe(
      [OPENING, `- ${"a".repeat(400)}`, `- ${"b".repeat(600)}`, "- and 2 more"].join("\n"),
    );
    expect(describeStoreGivenUp({ path: PATH, lost })).toBe(
      [OPENING, ...lost.map((thing) => `- ${thing}`)].join("\n"),
    );
  });
});
