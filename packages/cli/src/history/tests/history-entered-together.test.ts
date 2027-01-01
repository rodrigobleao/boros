import { describe, expect, it } from "vitest";
import { COMMIT, listed } from "../../testing/stored-events.ts";
import { historyLines } from "../history.ts";

describe("what the history says of the entry of a stream", () => {
  it.each([
    [
      "a stream that entered the trunk alone",
      { type: "StreamMerged", commit: COMMIT },
      "stream merged at 0123456789",
    ],
    [
      "a stream that entered before others, with which ones, in their order, and where the trunk moved",
      {
        type: "StreamMerged",
        commit: COMMIT,
        enteredWith: ["price-list", "gift-wrap"],
        trunkMovedTo: "fedcba9876543210fedcba9876543210fedcba98",
      },
      "stream merged at 0123456789, entered with price-list, gift-wrap; the trunk moved to fedcba9876",
    ],
    [
      "the last of the streams that entered together, and with which ones",
      { type: "StreamMerged", commit: COMMIT, enteredWith: ["price-list"] },
      "stream merged at 0123456789, entered with price-list",
    ],
  ])("says %s", (_what, body, expected) => {
    const lines = historyLines(listed([body]));
    expect(lines.map((line) => line.split("  ").slice(1).join("  "))).toEqual([expected]);
  });
});
